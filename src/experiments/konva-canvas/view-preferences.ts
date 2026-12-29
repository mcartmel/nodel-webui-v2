import { readablePortsEnabled } from './footprint-preferences';

export type WireVisibility = 'adaptive' | 'full' | 'selected' | 'hidden';
export type NodeDetail = 'adaptive' | 'full';
export type DetailBand = 'detailed' | 'intermediate' | 'overview' | 'network';
export type LabelTreatment = 'text' | 'bar' | 'omit';
export interface ViewPreferences { wireVisibility: WireVisibility; nodeDetail: NodeDetail; fade?: boolean; snapToGuides?: boolean }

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
    return { wireVisibility: validWire(value.wireVisibility) ? value.wireVisibility : 'adaptive', nodeDetail: validDetail(value.nodeDetail) ? value.nodeDetail : 'adaptive',
      ...(typeof value.fade === 'boolean' ? { fade: value.fade } : {}),
      ...(typeof value.snapToGuides === 'boolean' ? { snapToGuides: value.snapToGuides } : {}) };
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

/** Smooth CSS-pixel border width: a legible overview edge without scaling the hit target. */
export function cardStrokeWidth(scale: number): number {
  return visibilityAt(scale, cardStrokeStops);
}

export type CardEdgeRgb = readonly [red: number, green: number, blue: number];

/** Blend overview and working-scale edges across the 30% detail boundary. */
export function cardEdgeColor(scale: number, overview: CardEdgeRgb, normal: CardEdgeRgb): string {
  const t = visibilityAt(scale, cardEdgeStops);
  const channel = (index: 0 | 1 | 2) => Math.round(overview[index] + (normal[index] - overview[index]) * t);
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

/** Clamp all outlines continuously, leaving most of the shortest tile dimension filled. */
export function insetCardStroke(width: number, height: number, desired: number): number {
  return Math.min(desired, Math.max(0, Math.min(width, height) * .22));
}

/** Visible height *inside* the edge, not a stripe hidden under the outline. */
export function overviewStripHeight(height: number, worldPerPixel: number): number {
  return Math.min(1.6 * worldPerPixel, Math.max(0, height * .38 - .5 * worldPerPixel));
}

const cardStrokeStops = [[.05, 1], [.1, 1.15], [.25, 1.2], [.5, 1.1], [1, 1]] as const;
const cardEdgeStops = [[.25, 0], [.35, 1]] as const;
const gridOpacityStops = [[.1, 0], [.25, .3], [.5, .65], [.75, .9], [1, 1]] as const;

function visibilityAt(scale: number, points: readonly (readonly [number, number])[]): number {
  const s = Math.max(0, Number.isFinite(scale) ? scale : 0);
  if (s <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i]!; const [x0, y0] = points[i - 1]!;
    if (s <= x1) return y0 + (y1 - y0) * (s - x0) / (x1 - x0);
  }
  return 1;
}

export function gridDotOpacity(scale: number): number {
  return visibilityAt(scale, gridOpacityStops);
}

export function detailBand(scale: number, previous: 'detailed' | 'intermediate' | 'overview' | 'network' = 'detailed') {
  // Enter/leave thresholds differ slightly to prevent flicker around boundaries.
  if (previous === 'detailed' && scale >= .60) return 'detailed';
  if (previous === 'intermediate' && scale >= .27 && scale < .68) return 'intermediate';
  if (previous === 'overview' && scale >= .105 && scale < .33) return 'overview';
  if (previous === 'network' && scale < .14) return 'network';
  return scale >= .64 ? 'detailed' : scale >= .30 ? 'intermediate' : scale >= .12 ? 'overview' : 'network';
}

/** A modest title-only boost at lower zoom keeps names readable before they collapse. */
export function adaptiveTitleFontSize(baseSize: number, scale: number, previousSize = baseSize): number {
  // Keep the scale boundary stable while zooming back and forth around 50%.
  const boosted = previousSize > baseSize ? scale <= .53 : scale < .48;
  return boosted ? Math.min(20, baseSize + 5) : baseSize;
}

/** Decide independently for each label using its effective CSS-pixel size. */
export function labelTreatment(kind: 'title' | 'port' | 'status', scale: number,
  previous: LabelTreatment = 'text', availableWidth = Infinity, fontSize = kind === 'title' ? 15 : 11): LabelTreatment {
  const effective = Math.max(0, scale) * fontSize;
  const minWidth = kind === 'title' ? 18 : kind === 'status' ? 12 : 8;
  const textEnter = kind === 'title' ? 6.5 : kind === 'status' ? 8.5 : 7.2;
  const textLeave = textEnter - .5;
  const barEnter = kind === 'title' ? 3.5 : kind === 'status' ? 4.25 : 3.5;
  const barLeave = barEnter - .5;
  if (previous === 'text' && effective >= textLeave && availableWidth >= minWidth) return 'text';
  if (previous === 'bar' && effective >= barLeave) return effective >= textEnter && availableWidth >= minWidth ? 'text' : 'bar';
  if (previous === 'omit' && effective < barEnter) return 'omit';
  if (effective >= textEnter && availableWidth >= minWidth) return 'text';
  return effective >= barEnter ? 'bar' : 'omit';
}

/** Shared hysteresis state keeps later-mounted labels consistent at the same zoom. */
export class AdaptiveLabelBands {
  private readonly treatments = new Map<string, LabelTreatment>();
  private readonly titleBoosts = new Map<number, boolean>();

  titleFontSize(baseSize: number, scale: number): number {
    const previousSize = this.titleBoosts.get(baseSize) ? baseSize + 5 : baseSize;
    const size = adaptiveTitleFontSize(baseSize, scale, previousSize);
    this.titleBoosts.set(baseSize, size > baseSize);
    return size;
  }

  treatment(kind: 'title' | 'port' | 'status', scale: number, availableWidth: number, fontSize: number): LabelTreatment {
    const key = `${kind}:${fontSize}`;
    const previous = this.treatments.get(key) ?? 'omit';
    // A narrow card may draw a bar, but must not move the shared hysteresis band.
    this.treatments.set(key, labelTreatment(kind, scale, previous, Infinity, fontSize));
    return labelTreatment(kind, scale, previous, availableWidth, fontSize);
  }

  update(scale: number): void {
    this.treatment('port', scale, Infinity, 11);
    this.treatment('status', scale, Infinity, 11);
    this.treatment('title', scale, Infinity, this.titleFontSize(14, scale));
    this.treatment('title', scale, Infinity, this.titleFontSize(15, scale));
  }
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

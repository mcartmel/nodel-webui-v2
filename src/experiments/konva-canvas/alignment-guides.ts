import type { Point } from './selection-controller';

export interface AlignmentRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface AlignmentEntry { readonly key: string; readonly rect: AlignmentRect }
export type AlignmentAxis = 'x' | 'y';
export type AlignmentAnchor = 'start' | 'center' | 'end';
type XAnchor = { readonly x: number; readonly key: string };

/** A stable, bounded X-sorted broad-phase index for stationary card rectangles. */
export class AlignmentGuideIndex {
  private readonly entries = new Map<string, AlignmentRect>();
  private sorted: { readonly viewport: AlignmentRect | undefined; readonly anchors: readonly XAnchor[] } | undefined;

  get size(): number { return this.entries.size; }

  set(key: string, rect: AlignmentRect): void {
    if (!key || !validRect(rect)) { this.remove(key); return; }
    this.entries.set(key, copyRect(rect));
    this.sorted = undefined;
  }

  remove(key: string): void {
    if (this.entries.delete(key)) this.sorted = undefined;
  }

  /** Returns nearby rectangles in stable key order; incomplete means do not snap. */
  query(rect: AlignmentRect, padding: number, limit = 256, viewport?: AlignmentRect): { readonly entries: readonly AlignmentEntry[]; readonly complete: boolean } {
    if (!validRect(rect) || !Number.isFinite(padding) || padding < 0 || !Number.isInteger(limit) || limit < 1 || (viewport && !validRect(viewport))) {
      return { entries: [], complete: false };
    }
    const sorted = this.sortedAnchors(viewport);
    const left = rect.x - padding, right = rect.x + rect.width + padding;
    let low = 0, high = sorted.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (sorted[mid]!.x < left) low = mid + 1;
      else high = mid;
    }
    const candidates: AlignmentEntry[] = [];
    const seen = new Set<string>();
    const scanLimit = 4096;
    for (let i = low; i < sorted.length && sorted[i]!.x <= right; i++) {
      if (i - low >= scanLimit) return { entries: [], complete: false };
      const key = sorted[i]!.key;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = this.entries.get(key)!;
      if (entry.y + entry.height < rect.y - padding || entry.y > rect.y + rect.height + padding) continue;
      candidates.push({ key, rect: entry });
      if (candidates.length > limit) return { entries: [], complete: false };
    }
    candidates.sort((a, b) => compareKey(a.key, b.key));
    return { entries: candidates, complete: true };
  }

  clear(): void { this.entries.clear(); this.sorted = undefined; }

  private sortedAnchors(viewport?: AlignmentRect): readonly XAnchor[] {
    // Pointer samples can supply fresh viewport objects with unchanged bounds.
    if (this.sorted && sameRect(this.sorted.viewport, viewport)) return this.sorted.anchors;
    const view = viewport && copyRect(viewport);
    const sorted: XAnchor[] = [];
    for (const [key, rect] of this.entries) {
      // Exclude offscreen cards before their anchors can consume the scan budget.
      if (view && !intersects(rect, view)) continue;
      sorted.push({ x: rect.x, key }, { x: rect.x + rect.width / 2, key }, { x: rect.x + rect.width, key });
    }
    sorted.sort((a, b) => a.x - b.x || compareKey(a.key, b.key));
    this.sorted = { viewport: view, anchors: sorted };
    return sorted;
  }
}

export interface AlignmentHint { readonly key: string; readonly moving: AlignmentAnchor; readonly reference: AlignmentAnchor }
export interface AlignmentHints { readonly x?: AlignmentHint; readonly y?: AlignmentHint }
export interface AlignmentResolution {
  /** Raw pointer delta after movement-range clamping, before any snap correction. */
  readonly clampedRaw: Point;
  /** Final delta; an impossible axis remains exactly at clampedRaw. */
  readonly snapped: Point;
  readonly hints: AlignmentHints;
}
export interface AlignmentOptions {
  readonly scale: number;
  readonly range: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number };
  readonly previous?: AlignmentHints;
  readonly captureScreenPx?: number;
  readonly releaseScreenPx?: number;
  /** Maximum screen-space gap across the rectangles for considering them neighbours. */
  readonly neighbourScreenPx?: number;
  /** Optional world-space viewport; only references intersecting it are considered. */
  readonly viewport?: AlignmentRect;
  readonly queryLimit?: number;
}

const CAPTURE_PX = 6;
const RELEASE_PX = 9;
const NEIGHBOUR_PX = 240;
const anchors = (rect: AlignmentRect, axis: AlignmentAxis): readonly [number, number, number] => axis === 'x'
  ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width]
  : [rect.y, rect.y + rect.height / 2, rect.y + rect.height];
const anchorNames: readonly AlignmentAnchor[] = ['start', 'center', 'end'];
const gap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.max(a0 - b1, b0 - a1));
const bounded = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const compareKey = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const validRect = (rect: AlignmentRect) => Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0;
const copyRect = ({ x, y, width, height }: AlignmentRect): AlignmentRect => ({ x, y, width, height });
const sameRect = (a?: AlignmentRect, b?: AlignmentRect): boolean => a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const intersects = (a: AlignmentRect, b: AlignmentRect) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

/** Resolve independent X/Y card anchors against nearby stationary rectangles. */
export function resolveAlignmentGuides(
  index: AlignmentGuideIndex,
  moving: AlignmentRect,
  raw: Point,
  options: AlignmentOptions,
): AlignmentResolution {
  const { minX, maxX, minY, maxY } = options.range;
  const rawDelta = { x: Number.isFinite(raw.x) ? raw.x : 0, y: Number.isFinite(raw.y) ? raw.y : 0 };
  const clampedRaw = { x: bounded(rawDelta.x, minX, maxX), y: bounded(rawDelta.y, minY, maxY) };
  const unchanged = { clampedRaw, snapped: clampedRaw, hints: {} as AlignmentHints };
  if (!validRect(moving) || !Number.isFinite(options.scale) || options.scale <= 0 ||
      ![minX, maxX, minY, maxY].every(Number.isFinite) || minX > maxX || minY > maxY) return unchanged;
  const capture = (options.captureScreenPx ?? CAPTURE_PX) / options.scale;
  const release = (options.releaseScreenPx ?? RELEASE_PX) / options.scale;
  const neighbour = (options.neighbourScreenPx ?? NEIGHBOUR_PX) / options.scale;
  if (!Number.isFinite(capture) || !Number.isFinite(release) || !Number.isFinite(neighbour) ||
      capture < 0 || release < capture || neighbour < release || (options.viewport && !validRect(options.viewport))) return unchanged;
  const moved = { ...moving, x: moving.x + clampedRaw.x, y: moving.y + clampedRaw.y };
  const rawMoved = { ...moving, x: moving.x + rawDelta.x, y: moving.y + rawDelta.y };
  const nearby = index.query(moved, neighbour, options.queryLimit, options.viewport);
  if (!nearby.complete) return unchanged;
  const references = nearby.entries;

  const pick = (axis: AlignmentAxis): { correction: number; hint: AlignmentHint } | undefined => {
    const axisMin = axis === 'x' ? minX : minY, axisMax = axis === 'x' ? maxX : maxY;
    const moveAnchors = anchors(rawMoved, axis);
    const previous = options.previous?.[axis];
    const choices: { correction: number; distance: number; neighbourGap: number; held: boolean; hint: AlignmentHint }[] = [];
    for (const entry of references) {
      const refAnchors = anchors(entry.rect, axis);
      const crossGap = axis === 'x' ? gap(moved.y, moved.y + moved.height, entry.rect.y, entry.rect.y + entry.rect.height)
        : gap(moved.x, moved.x + moved.width, entry.rect.x, entry.rect.x + entry.rect.width);
      if (crossGap > neighbour) continue;
      for (let mi = 0; mi < 3; mi++) for (let ri = 0; ri < 3; ri++) {
        if (mi !== ri) continue;
        const correction = refAnchors[ri]! - moveAnchors[mi]!;
        const distance = Math.abs(correction) * options.scale;
        const hint = { key: entry.key, moving: anchorNames[mi]!, reference: anchorNames[ri]! };
        const held = !!previous && previous.key === hint.key && previous.moving === hint.moving && previous.reference === hint.reference;
        if (distance > (held ? release * options.scale : capture * options.scale)) continue;
        const result = rawDelta[axis] + correction;
        if (result < axisMin || result > axisMax) continue;
        const neighbourGap = crossGap;
        choices.push({ correction, distance, neighbourGap, held, hint });
      }
    }
    choices.sort((a, b) => Number(b.held) - Number(a.held) || a.distance - b.distance || a.neighbourGap - b.neighbourGap ||
      compareKey(a.hint.key, b.hint.key) || anchorNames.indexOf(a.hint.moving) - anchorNames.indexOf(b.hint.moving) ||
      anchorNames.indexOf(a.hint.reference) - anchorNames.indexOf(b.hint.reference));
    const best = choices[0];
    return best && { correction: best.correction, hint: best.hint };
  };
  const x = pick('x'), y = pick('y');
  return {
    clampedRaw,
    snapped: { x: x ? rawDelta.x + x.correction : clampedRaw.x, y: y ? rawDelta.y + y.correction : clampedRaw.y },
    hints: { ...(x ? { x: x.hint } : {}), ...(y ? { y: y.hint } : {}) },
  };
}

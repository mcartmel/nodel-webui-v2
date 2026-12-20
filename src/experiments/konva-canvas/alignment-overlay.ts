import Konva from 'konva';
import type { AlignmentAxis, AlignmentHint, AlignmentRect } from './alignment-guides';

interface GuideReference { readonly hint: AlignmentHint; readonly rect: AlignmentRect }
export interface GuideInk {
  readonly moving: AlignmentRect;
  readonly snap: boolean;
  readonly x: GuideReference | undefined;
  readonly y: GuideReference | undefined;
}

type Span = readonly [coordinate: number, movingStart: number, movingEnd: number, refStart: number, refEnd: number];

function span(axis: AlignmentAxis, moving: AlignmentRect, guide: GuideReference | undefined): Span | undefined {
  if (!guide) return;
  const { hint, rect } = guide;
  const fraction = hint.reference === 'start' ? 0 : hint.reference === 'center' ? 0.5 : 1;
  return axis === 'x'
    ? [rect.x + fraction * rect.width, moving.y, moving.y + moving.height, rect.y, rect.y + rect.height]
    : [rect.y + fraction * rect.height, moving.x, moving.x + moving.width, rect.x, rect.x + rect.width];
}

const same = (a: Span | undefined, b: Span | undefined) => a === b || !!a && !!b && a.every((value, i) => value === b[i]);

/** Two transient axes, painted into the existing non-listening trace canvas. */
export function createAlignmentOverlay(scale: () => number, systemInk: () => string) {
  let x: Span | undefined, y: Span | undefined, snap = false;
  const shape = new Konva.Shape({ name: 'topology-alignment-guides', listening: false, sceneFunc({ _context: ctx }) {
    if (!x && !y) return;
    const worldPixel = 1 / scale();
    if (!(worldPixel > 0) || !Number.isFinite(worldPixel)) return;
    const tick = 3 * worldPixel;
    const line = (guide: Span, axis: AlignmentAxis) => {
      const [at, a, b, c, d] = guide;
      const start = Math.min(a, c), end = Math.max(b, d);
      ctx.beginPath();
      if (axis === 'x') { ctx.moveTo(at, start); ctx.lineTo(at, end); }
      else { ctx.moveTo(start, at); ctx.lineTo(end, at); }
      if (!snap) ctx.setLineDash([4 * worldPixel, 3 * worldPixel]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      for (const stop of new Set([a, b, c, d])) {
        if (axis === 'x') { ctx.moveTo(at - tick, stop); ctx.lineTo(at + tick, stop); }
        else { ctx.moveTo(stop, at - tick); ctx.lineTo(stop, at + tick); }
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.strokeStyle = systemInk() || '#d95d11';
    ctx.lineWidth = 1.5 * worldPixel;
    if (x) line(x, 'x');
    if (y) line(y, 'y');
    ctx.restore();
  } });

  return {
    shape,
    get active() { return !!(x || y); },
    set(ink?: GuideInk): boolean {
      const nextX = ink && span('x', ink.moving, ink.x), nextY = ink && span('y', ink.moving, ink.y);
      if (same(x, nextX) && same(y, nextY) && (!nextX && !nextY || snap === ink?.snap)) return false;
      x = nextX; y = nextY; snap = ink?.snap ?? false;
      return true;
    },
  };
}

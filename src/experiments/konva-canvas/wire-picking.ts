import type { Point } from './fixture';
import type { RenderedWire } from './retained-routing';
import { expandRect, RouteSpatialIndex } from './route-spatial-index';

/** The same world-space stroke as Konva's hit canvas, but with every matching
 * shape returned instead of the top pixel's one colour key. */
export const WIRE_HIT_WIDTH = 14;

/** Control hull plus arrow and stroke; cheap enough for provisional paths. */
export function wireInkBounds({ curves, arrow }: RenderedWire) {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  const include = (point: Point) => {
    x = Math.min(x, point.x); y = Math.min(y, point.y);
    right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
  };
  for (const { start, control1, control2, end } of curves) { include(start); include(control1); include(control2); include(end); }
  if (arrow) { include(arrow.tip); include(arrow.left); include(arrow.right); }
  return expandRect({ x, y, width: right - x, height: bottom - y }, WIRE_HIT_WIDTH / 2);
}

export class WirePicking {
  private readonly index = new RouteSpatialIndex<string>(384, 384);
  private readonly paths = new WeakMap<RenderedWire, { stroke: Path2D; arrow?: Path2D }>();
  private context?: CanvasRenderingContext2D | null;

  update(id: string, geometry: RenderedWire): void {
    const next = wireInkBounds(geometry);
    // Style changes often leave the outer control hull unchanged. The narrow
    // phase always fetches the latest geometry, never a path keyed by id.
    const old = this.index.get(id);
    if (old && old.x === next.x && old.y === next.y && old.width === next.width && old.height === next.height) return;
    this.index.set(id, next);
  }

  remove(id: string): void { this.index.remove(id); }
  clear(): void { this.index.clear(); }
  /** Control hull plus arrow and stroke of the published ink, including during a drag. */
  bounds(id: string) { return this.index.get(id); }

  at(point: Point, visibleGeometry: (id: string) => RenderedWire | undefined): string[] {
    const context = this.context ??= document.createElement('canvas').getContext('2d');
    if (!context) return [];
    context.lineWidth = WIRE_HIT_WIDTH;
    const hits: string[] = [];
    this.index.query({ ...point, width: 0, height: 0 }, { remaining: Infinity }, id => {
      const geometry = visibleGeometry(id);
      if (!geometry) return;
      let paths = this.paths.get(geometry);
      if (!paths) {
        const stroke = new Path2D();
        stroke.moveTo(geometry.curves[0]!.start.x, geometry.curves[0]!.start.y);
        for (const { control1: a, control2: b, end } of geometry.curves) stroke.bezierCurveTo(a.x, a.y, b.x, b.y, end.x, end.y);
        paths = { stroke };
        if (geometry.arrow) {
          const { tip, left, right } = geometry.arrow;
          const arrow = paths.arrow = new Path2D();
          arrow.moveTo(tip.x, tip.y); arrow.lineTo(left.x, left.y); arrow.lineTo(right.x, right.y); arrow.closePath();
        }
        this.paths.set(geometry, paths);
      }
      if (context.isPointInStroke(paths.stroke, point.x, point.y) ||
          (paths.arrow && context.isPointInPath(paths.arrow, point.x, point.y))) hits.push(id);
    });
    return hits.sort();
  }
}

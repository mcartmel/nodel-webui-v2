import { curveArrow, type Curve } from './fixture';

/** One geometry for painting, hit testing, framing, and foreground traces. */
export type RenderedWire = { curves: Curve[]; arrow: ReturnType<typeof curveArrow> };

export function renderedWire(curves: Curve[]): RenderedWire {
  const socket = curves.at(-1)!.end;
  let arrow: RenderedWire['arrow'];
  for (let i = curves.length - 1; i >= 0 && !arrow; i--) arrow = curveArrow(curves[i]!, socket);
  return { curves, arrow };
}

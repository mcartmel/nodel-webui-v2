import type { Point } from './fixture';

// Changing the reference pin can introduce roundoff in the translated layout.
export function arrangePositionChanged(current: Point, proposed: Point): boolean {
  return Math.abs(current.x - proposed.x) > 1e-9 || Math.abs(current.y - proposed.y) > 1e-9;
}

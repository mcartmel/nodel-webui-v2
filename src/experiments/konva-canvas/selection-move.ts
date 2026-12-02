import type { Point } from './selection-controller';
import { SESSION_LAYOUT_WORLD_LIMIT, type SessionCardPosition } from './session-layout';

export interface MovedCardPosition extends Readonly<SessionCardPosition> { readonly id: string }
export interface CompletedCardMovement {
  readonly generation: symbol;
  readonly before: readonly MovedCardPosition[];
  readonly after: readonly MovedCardPosition[];
}

export interface MovementRange { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number }

/** Precompute the intersection of every member's safe translation range. */
export function movementRange(points: Iterable<Point>): MovementRange {
  const limit = SESSION_LAYOUT_WORLD_LIMIT;
  let minX = -Infinity, minY = -Infinity, maxX = Infinity, maxY = Infinity;
  for (const { x, y } of points) {
    minX = Math.max(minX, -limit - x); maxX = Math.min(maxX, limit - x);
    minY = Math.max(minY, -limit - y); maxY = Math.min(maxY, limit - y);
  }
  return { minX, minY, maxX, maxY };
}

export function clampMovementDelta({ x, y }: Point, { minX, maxX, minY, maxY }: MovementRange): Point {
  return { x: Number.isNaN(x) ? 0 : Math.max(minX, Math.min(maxX, x)), y: Number.isNaN(y) ? 0 : Math.max(minY, Math.min(maxY, y)) };
}

export function incidentMovementEdges(ids: Iterable<string>, incident: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const result = new Set<string>();
  for (const id of ids) for (const edge of incident.get(id) ?? []) result.add(edge);
  return result;
}

/** Select-mode handoff at the screen-space drag threshold. Pending clicks never reach this seam. */
export interface SelectionMoveStart {
  readonly pointerId: number;
  readonly anchorId: string;
  readonly memberIds: readonly string[];
  readonly startWorld: Point;
}

export interface SelectionMoveSession {
  update(world: Point): void;
  finish(world: Point): void;
  cancel(): void;
}

/** The movement implementation owns positions, reservations, pinning and settlement. */
export type BeginSelectionMove = (start: SelectionMoveStart) => SelectionMoveSession | undefined;

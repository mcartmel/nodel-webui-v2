import type { WorldRect } from './world-route';

export const expandRect = ({ x, y, width, height }: WorldRect, pad: number): WorldRect =>
  ({ x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad });

export function rectsTouch(a: WorldRect, b: WorldRect): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

const CELL_LIMIT = 96;
const RESERVATION_CELL = 768;
// Integer pairs in the supported world fit exactly in one JS number. Keep
// exceptional coordinates distinct without building strings on every probe.
const cellKey = (x: number, y: number) => Math.abs(x) < 2 ** 25 && Math.abs(y) < 2 ** 25
  ? x * 2 ** 26 + y : `${x},${y}`;
type CellKey = ReturnType<typeof cellKey>;

/** Cover all candidate queries and memberships, regardless of grid alignment.
 * Half a cell on both routes detects even disjoint runs sharing a visit budget. */
export function reservationGridBounds(rect: WorldRect): WorldRect | undefined {
  const columns = Math.ceil(rect.width / RESERVATION_CELL) + 1, rows = Math.ceil(rect.height / RESERVATION_CELL) + 1;
  return columns * rows <= CELL_LIMIT ? expandRect(rect, RESERVATION_CELL / 2) : undefined;
}

/** World grid with reverse membership. Large rectangles use one spill bucket;
 * large queries fall back to a lazy scan charged to the same search budget. */
export class RouteSpatialIndex<T> {
  private readonly entries = new Map<T, { rect: WorldRect; cells?: CellKey[] }>();
  private readonly cells = new Map<CellKey, Set<T>>();
  private readonly spill = new Set<T>();
  private coarse?: { all: RouteSpatialIndex<T>; spill: RouteSpatialIndex<T> };

  constructor(private readonly cellWidth = 192, private readonly cellHeight = 192) {}

  /** Only the order-sensitive allocator needs a second scale. Wide probes
   * use the mirror; narrow probes check only fine-grid overflow there. Neither
   * spends visits on distant allocations unless the coarse grid also spills. */
  static reservations<T>(width = 192, height = 192): RouteSpatialIndex<T> {
    const index = new RouteSpatialIndex<T>(width, height);
    const coarse = () => new RouteSpatialIndex<T>(RESERVATION_CELL, RESERVATION_CELL);
    index.coarse = { all: coarse(), spill: coarse() };
    return index;
  }

  get(key: T): WorldRect | undefined { return this.entries.get(key)?.rect; }

  private keys(rect: WorldRect): CellKey[] | undefined {
    const x0 = Math.floor(rect.x / this.cellWidth), x1 = Math.floor((rect.x + rect.width) / this.cellWidth);
    const y0 = Math.floor(rect.y / this.cellHeight), y1 = Math.floor((rect.y + rect.height) / this.cellHeight);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > CELL_LIMIT) return;
    const cells: CellKey[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.push(cellKey(x, y));
    return cells;
  }

  set(key: T, rect: WorldRect): void {
    this.remove(key);
    const cells = this.keys(rect);
    this.entries.set(key, { rect, ...(cells ? { cells } : {}) });
    this.coarse?.all.set(key, rect);
    if (!cells) {
      if (this.coarse) this.coarse.spill.set(key, rect); else this.spill.add(key);
    } else for (const cell of cells) {
      const members = this.cells.get(cell) ?? new Set();
      members.add(key);
      this.cells.set(cell, members);
    }
  }

  remove(key: T): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.coarse?.all.remove(key);
    if (!entry.cells) {
      if (this.coarse) this.coarse.spill.remove(key); else this.spill.delete(key);
    } else for (const cell of entry.cells) {
      const members = this.cells.get(cell)!;
      members.delete(key);
      if (!members.size) this.cells.delete(cell);
    }
  }

  /** False means the caller must not certify clearance on this query. */
  query(rect: WorldRect, budget: { remaining: number }, visit: (key: T, rect: WorldRect) => void | false): boolean {
    return this.search(rect, budget, visit) !== 'exhausted';
  }

  private search(rect: WorldRect, budget: { remaining: number }, visit: (key: T, rect: WorldRect) => void | false): 'complete' | 'stopped' | 'exhausted' {
    if (!this.entries.size) return 'complete';
    const x0 = Math.floor(rect.x / this.cellWidth), x1 = Math.floor((rect.x + rect.width) / this.cellWidth);
    const y0 = Math.floor(rect.y / this.cellHeight), y1 = Math.floor((rect.y + rect.height) / this.cellHeight);
    const rows = y1 - y0 + 1, count = rows * (x1 - x0 + 1);
    const wide = count > CELL_LIMIT;
    if (this.coarse) {
      if (wide) return this.coarse.all.search(rect, budget, visit);
      const result = this.coarse.spill.search(rect, budget, visit);
      if (result !== 'complete') return result;
    }
    // Visit the same buckets in the same order without materializing a key
    // array and a bucket array for every segment of every candidate.
    const seen = !wide && count > 1 ? new Set<T>() : undefined;
    for (let i = -1; i < (wide ? 0 : count); i++) {
      const bucket = i >= 0 ? this.cells.get(cellKey(x0 + Math.floor(i / rows), y0 + i % rows))
        : wide ? this.entries.keys() : this.spill;
      if (!bucket) continue;
      for (const key of bucket) {
        if (budget.remaining <= 0) return 'exhausted';
        budget.remaining--;
        if (seen?.has(key)) continue;
        seen?.add(key);
        const entry = this.entries.get(key)!;
        if (rectsTouch(rect, entry.rect) && visit(key, entry.rect) === false) return 'stopped';
      }
    }
    return 'complete';
  }

  clear(): void {
    this.entries.clear(); this.cells.clear(); this.spill.clear();
    this.coarse?.all.clear(); this.coarse?.spill.clear();
  }
}

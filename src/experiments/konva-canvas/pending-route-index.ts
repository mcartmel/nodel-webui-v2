import { rectsTouch } from './route-spatial-index';
import type { WorldRect } from './world-route';

interface Cell {
  x: number;
  y: number;
  width: number;
  height: number;
  parent?: Cell;
  children?: Map<number, Cell>;
  ids?: Set<string>;
}

// The supported map positions are within ±1M. An unusually large hull
// stays at the root (still charged to the query budget).
const LIMIT = 2 ** 22;
const root = (): Cell => ({ x: -LIMIT, y: -LIMIT, width: 2 * LIMIT, height: 2 * LIMIT });

/** Sparse hierarchy for pending-route lookups. A long crossing hull lives
 * in a handful of cells at a fitting scale; wide queries skip empty and
 * disjoint branches instead of falling back to insertion order. */
export class PendingRouteIndex {
  private root = root();
  private readonly entries = new Map<string, { bounds: WorldRect; cells: Cell[] }>();

  set(id: string, bounds: WorldRect): void {
    const prev = this.entries.get(id)?.bounds;
    if (prev && prev.x === bounds.x && prev.y === bounds.y && prev.width === bounds.width && prev.height === bounds.height) return;
    this.delete(id);
    const cells: Cell[] = [];
    const add = (cell: Cell) => {
      const width = cell.width / 2;
      if (width < Math.max(512, bounds.width, bounds.height) || bounds.x < -LIMIT || bounds.y < -LIMIT ||
          bounds.x + bounds.width > LIMIT || bounds.y + bounds.height > LIMIT) {
        (cell.ids ??= new Set()).add(id);
        cells.push(cell);
        return;
      }
      for (let i = 0; i < 4; i++) {
        const x = cell.x + (i & 1) * width, y = cell.y + (i >> 1) * width;
        if (!rectsTouch(bounds, { x, y, width, height: width })) continue;
        const children = cell.children ??= new Map();
        let child = children.get(i);
        if (!child) children.set(i, child = { x, y, width, height: width, parent: cell });
        add(child);
      }
    };
    add(this.root);
    this.entries.set(id, { bounds, cells });
  }

  delete(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    for (const cell of entry.cells) {
      cell.ids!.delete(id);
      for (let child = cell; child.parent && !child.ids?.size && !child.children?.size;) {
        const parent = child.parent;
        const i = Number(child.x !== parent.x) + 2 * Number(child.y !== parent.y);
        parent.children!.delete(i);
        child = parent;
      }
    }
  }

  /** True means complete; an application stop or a spent budget returns false. */
  query(view: WorldRect, budget: { remaining: number }, visit: (id: string) => void | false): boolean {
    const seen = new Set<string>();
    const search = (cell: Cell): boolean => {
      if (budget.remaining <= 0) return false;
      budget.remaining--;
      for (const id of cell.ids ?? []) {
        if (budget.remaining <= 0) return false;
        budget.remaining--;
        if (seen.has(id)) continue;
        seen.add(id);
        if (rectsTouch(view, this.entries.get(id)!.bounds) && visit(id) === false) return false;
      }
      for (const child of cell.children?.values() ?? []) {
        if (rectsTouch(view, child) && !search(child)) return false;
      }
      return true;
    };
    return search(this.root);
  }

  clear(): void { this.entries.clear(); this.root = root(); }
}

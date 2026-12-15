import { PendingRouteIndex } from './pending-route-index';
import type { WorldRect } from './world-route';

/** First unsafe-to-reorder allocation, with logarithmic insertion/removal. */
class OrderBarriers {
  private readonly heap: number[] = [];
  private readonly positions = new Map<number, number>();
  get first(): number { return this.heap[0] ?? Infinity; }

  add(order: number): void {
    if (this.positions.has(order)) return;
    this.positions.set(order, this.heap.length);
    this.heap.push(order);
    this.up(this.heap.length - 1);
  }

  delete(order: number): void {
    const index = this.positions.get(order);
    if (index === undefined) return;
    this.positions.delete(order);
    const last = this.heap.pop()!;
    if (index === this.heap.length) return;
    this.heap[index] = last;
    this.positions.set(last, index);
    if (last < order) this.up(index);
    else for (let i = index; ;) {
      const left = i * 2 + 1, right = left + 1;
      const child = (this.heap[right] ?? Infinity) < (this.heap[left] ?? Infinity) ? right : left;
      if ((this.heap[child] ?? Infinity) >= last) break;
      this.swap(i, child);
      i = child;
    }
  }

  private up(index: number): void {
    for (let i = index; i > 0;) {
      const parent = (i - 1) >> 1;
      if (this.heap[parent]! <= this.heap[i]!) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  private swap(a: number, b: number): void {
    const first = this.heap[a]!, second = this.heap[b]!;
    this.heap[a] = second; this.heap[b] = first;
    this.positions.set(first, b); this.positions.set(second, a);
  }

  clear(): void { this.heap.length = 0; this.positions.clear(); }
}

/** Only pending progressive work is indexed. Query the current camera once
 * per batch; neither camera changes nor a crowded viewport require a sweep. */
export class ProgressiveRouteQueue {
  private readonly ids = new Map<string, { order: number; influence: WorldRect | undefined }>();
  private readonly ink = new PendingRouteIndex();
  private readonly influence = new PendingRouteIndex();
  private readonly barriers = new OrderBarriers();
  private serial = 0;
  private visibleStreak = 0;

  get size(): number { return this.ids.size; }
  has(id: string): boolean { return this.ids.has(id); }

  add(id: string, ink: WorldRect | undefined, influence: WorldRect | undefined): void {
    const previous = this.ids.get(id);
    const order = previous?.order ?? this.serial++;
    this.ids.set(id, { order, influence });
    if (influence) {
      this.influence.set(id, influence);
      if (previous && !previous.influence) this.barriers.delete(order);
    } else {
      this.influence.delete(id);
      this.barriers.add(order);
    }
    this.updateInk(id, ink);
  }

  updateInk(id: string, bounds: WorldRect | undefined): void {
    if (bounds) this.ink.set(id, bounds); else this.ink.delete(id);
  }

  delete(id: string): void {
    const previous = this.ids.get(id);
    this.ids.delete(id);
    this.ink.delete(id); this.influence.delete(id);
    if (previous && !previous.influence) this.barriers.delete(previous.order);
    if (!this.size) this.visibleStreak = 0;
  }

  clear(): void {
    this.ids.clear(); this.ink.clear(); this.influence.clear(); this.barriers.clear();
    this.visibleStreak = this.serial = 0;
  }

  *batch(view: WorldRect | undefined, paints: (id: string) => boolean): Generator<string, void> {
    const visible: string[] = [];
    const firstOrder = this.ids.values().next().value?.order;
    if (view && firstOrder !== undefined && firstOrder < this.barriers.first) this.ink.query(view, { remaining: 192 }, id => {
      if (paints(id) && visible.push(id) === 36) return false;
      return;
    });
    const proofBudget = { remaining: 256 };
    let cursor = 0;
    for (let work = 0; work < 48 && this.size; work++) {
      while (cursor < visible.length && !this.has(visible[cursor]!)) cursor++;
      const fifo = this.ids.keys().next().value!;
      let priority: string | undefined;
      // Adjacent allocations commute only when neither can affect the
      // other's reservation or touch the same budgeted search buckets.
      while (this.visibleStreak < 3 && proofBudget.remaining > 0 && cursor < visible.length && priority === undefined) {
        const id = visible[cursor++]!, row = this.ids.get(id);
        if (id === fifo || (row?.influence && row.order < this.barriers.first && this.influence.query(row.influence, proofBudget, other =>
          this.ids.get(other)!.order < row.order ? false : undefined))) priority = id;
      }
      // Carry the quota across frames: even a single slow route per frame
      // cannot starve the FIFO backlog behind newly discovered visible ink.
      this.visibleStreak = priority && priority !== fifo ? this.visibleStreak + 1 : 0;
      const id = priority ?? fifo;
      this.delete(id);
      yield id;
    }
  }
}

/** Pure selection/tool state. Inspection (card/port/wire tracing) intentionally lives elsewhere. */
export type CanvasTool = 'pan' | 'select';
export type SelectionGestureKind = 'marquee' | 'move' | 'pan';
export interface SelectionGesture {
  readonly kind: SelectionGestureKind;
  readonly pointerId: number;
  readonly selectedAtStart: ReadonlySet<string>;
  readonly additive: boolean;
  readonly start: Point;
  readonly current: Point;
}
export interface Point { readonly x: number; readonly y: number }
export interface Rect { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export interface SelectionSnapshot {
  readonly tool: CanvasTool;
  readonly selected: ReadonlySet<string>;
  readonly primary: string | undefined;
  readonly focused: string | undefined;
  readonly gesture: SelectionGesture | undefined;
}
export type SelectionListener = (snapshot: SelectionSnapshot) => void;

/** The selected set is for moving only; focused remains an independent keyboard/inspection anchor. */
export class SelectionController {
  private toolValue: CanvasTool = 'pan';
  private selectedValue = new Set<string>();
  private primaryValue: string | undefined;
  private focusedValue: string | undefined;
  private gestureValue: SelectionGesture | undefined;
  private listeners = new Set<SelectionListener>();

  get tool(): CanvasTool { return this.toolValue; }

  get snapshot(): SelectionSnapshot {
    return { tool: this.toolValue, selected: new Set(this.selectedValue), primary: this.primaryValue, focused: this.focusedValue, gesture: this.gestureValue && { ...this.gestureValue, selectedAtStart: new Set(this.gestureValue.selectedAtStart) } };
  }
  subscribe(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }
  setTool(tool: CanvasTool): void { if (tool !== this.toolValue) { this.toolValue = tool; this.emit(); } }
  setFocus(id: string | undefined): void { if (id !== this.focusedValue) { this.focusedValue = id; this.emit(); } }
  selectOne(id: string, focus = true): void {
    this.selectedValue = new Set([id]); this.primaryValue = id;
    if (focus) this.focusedValue = id;
    this.emit();
  }
  clear(): void { if (!this.selectedValue.size && !this.primaryValue) return; this.selectedValue.clear(); this.primaryValue = undefined; this.emit(); }
  toggle(id: string): void {
    const next = new Set(this.selectedValue);
    if (next.has(id)) next.delete(id); else next.add(id);
    this.selectedValue = next;
    this.primaryValue = next.has(id) ? id : next.values().next().value;
    this.focusedValue = id;
    this.emit();
  }
  replace(ids: Iterable<string>, primary?: string): void { this.setMembership(new Set(ids), primary); }
  union(ids: Iterable<string>): void { const next = new Set(this.selectedValue); for (const id of ids) next.add(id); this.setMembership(next, this.primaryValue); }
  /** A plain click collapses on release, so an already-selected card can begin a group drag. */
  clickCard(id: string, shift = false): void { if (shift) this.toggle(id); else this.selectOne(id); }
  beginGesture(kind: SelectionGestureKind, pointerId: number, start: Point, additive = false): boolean {
    if (this.gestureValue) return false;
    this.gestureValue = { kind, pointerId, selectedAtStart: new Set(this.selectedValue), additive, start, current: start };
    this.emit(); return true;
  }
  updateGesture(pointerId: number, current: Point): boolean {
    if (!this.gestureValue || this.gestureValue.pointerId !== pointerId) return false;
    this.gestureValue = { ...this.gestureValue, current }; this.emit(); return true;
  }
  finishMarquee(pointerId: number, hits: Iterable<string>): boolean {
    const gesture = this.gestureValue;
    if (!gesture || gesture.pointerId !== pointerId || gesture.kind !== 'marquee') return false;
    const next = gesture.additive ? new Set(gesture.selectedAtStart) : new Set<string>();
    for (const id of hits) next.add(id);
    this.gestureValue = undefined; this.setMembership(next, next.values().next().value); return true;
  }
  finishGesture(pointerId: number): boolean {
    if (!this.gestureValue || this.gestureValue.pointerId !== pointerId) return false;
    this.gestureValue = undefined; this.emit(); return true;
  }
  cancelGesture(pointerId?: number): boolean {
    const gesture = this.gestureValue;
    if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return false;
    this.gestureValue = undefined;
    if (gesture.kind === 'marquee') this.setMembership(new Set(gesture.selectedAtStart), this.primaryValue);
    else this.emit();
    return true;
  }
  /** Browse mounted-card order without changing membership unless Shift+Space toggles. */
  browse(ids: readonly string[], direction: -1 | 1): string | undefined {
    if (!ids.length) return undefined;
    const index = this.focusedValue ? ids.indexOf(this.focusedValue) : -1;
    const nextIndex = index < 0 ? (direction > 0 ? 0 : ids.length - 1) : (index + direction + ids.length) % ids.length;
    const next = ids[nextIndex];
    this.setFocus(next); return next;
  }
  removeMissing(existing: ReadonlySet<string>): void {
    const next = new Set([...this.selectedValue].filter(id => existing.has(id)));
    const primary = this.primaryValue && existing.has(this.primaryValue) ? this.primaryValue : next.values().next().value;
    const focused = this.focusedValue && existing.has(this.focusedValue) ? this.focusedValue : undefined;
    const gesture = this.gestureValue;
    const start = gesture && new Set([...gesture.selectedAtStart].filter(id => existing.has(id)));
    const prunedGesture = !!gesture && !!start && start.size !== gesture.selectedAtStart.size;
    if (prunedGesture) this.gestureValue = { ...gesture, selectedAtStart: start };
    if (prunedGesture || next.size !== this.selectedValue.size || primary !== this.primaryValue || focused !== this.focusedValue) {
      this.selectedValue = next; this.primaryValue = primary; this.focusedValue = focused; this.emit();
    }
  }
  private setMembership(ids: Set<string>, primary?: string): void {
    this.selectedValue = ids;
    this.primaryValue = primary && ids.has(primary) ? primary : ids.values().next().value;
    this.emit();
  }
  private emit(): void { const snapshot = this.snapshot; for (const listener of this.listeners) listener(snapshot); }
}

export interface KeyboardSelectionResult { readonly handled: boolean; readonly focusId?: string | undefined }
/** Keyboard policy helper; the DOM owner decides focus scope and prevents default only when handled. */
export function handleSelectionKey(controller: SelectionController, key: string, cardOrder: readonly string[], shift = false): KeyboardSelectionResult {
  if (controller.snapshot.tool !== 'select') return { handled: false };
  if (key === 'ArrowDown' || key === 'ArrowRight') return { handled: true, focusId: controller.browse(cardOrder, 1) };
  if (key === 'ArrowUp' || key === 'ArrowLeft') return { handled: true, focusId: controller.browse(cardOrder, -1) };
  if (key === ' ' && shift) {
    const focused = controller.snapshot.focused;
    if (!focused) return { handled: false };
    controller.toggle(focused); return { handled: true, focusId: focused };
  }
  return { handled: false };
}

/** Transform all four corners; this remains correct for translated/scaled stage transforms. */
export function screenRectToWorld(rect: Rect, inverse: (point: Point) => Point): Rect {
  const points = [inverse({ x: rect.left, y: rect.top }), inverse({ x: rect.right, y: rect.top }), inverse({ x: rect.right, y: rect.bottom }), inverse({ x: rect.left, y: rect.bottom })];
  return bounds(points);
}
export function normalizedRect(a: Point, b: Point): Rect { return bounds([a, b]); }
export function intersects(a: Rect, b: Rect): boolean { return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top; }
export function cardsIntersecting(rect: Rect, cards: Iterable<{ id: string; body: Rect }>): string[] {
  const result: string[] = [];
  for (const card of cards) if (intersects(rect, card.body)) result.push(card.id);
  return result;
}
function bounds(points: readonly Point[]): Rect {
  return { left: Math.min(...points.map(p => p.x)), top: Math.min(...points.map(p => p.y)), right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)) };
}

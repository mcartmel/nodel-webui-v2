import Konva from 'konva';
import type { Point, Rect, SelectionSnapshot } from './selection-controller';

export interface SelectionBody { readonly id: string; readonly rect: Rect }
export interface SelectionOverlayOptions { readonly stroke: string; readonly fill: string; readonly strokeWidth?: number }

/** Follow the world-space card body, but keep the border readable in CSS pixels even at fitted scale. */
export function createSelectionOutline(body: Rect, options: SelectionOverlayOptions): Konva.Rect {
  return new Konva.Rect({ x: body.left, y: body.top, width: body.right - body.left, height: body.bottom - body.top,
    stroke: options.stroke, strokeWidth: options.strokeWidth ?? 2, strokeScaleEnabled: false, fillEnabled: false,
    listening: false, perfectDrawEnabled: false, name: 'selection-outline' });
}
export function createMarquee(rect: Rect, options: SelectionOverlayOptions): Konva.Rect {
  return new Konva.Rect({ x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top,
    stroke: options.stroke, strokeWidth: options.strokeWidth ?? 1, fill: options.fill, dash: [5, 4], listening: false, perfectDrawEnabled: false, name: 'selection-marquee' });
}
/** Reconcile only membership changes; caller owns positioning and draw scheduling. */
export function reconcileSelectionOutlines(
  outlines: Map<string, Konva.Rect>, selected: ReadonlySet<string>, bodies: ReadonlyMap<string, Rect>, options: SelectionOverlayOptions,
): { readonly added: readonly string[]; readonly removed: readonly string[] } {
  const removed: string[] = [], added: string[] = [];
  for (const [id, outline] of outlines) if (!selected.has(id) || !bodies.has(id)) { outline.destroy(); outlines.delete(id); removed.push(id); }
  for (const id of selected) if (!outlines.has(id) && bodies.has(id)) { outlines.set(id, createSelectionOutline(bodies.get(id)!, options)); added.push(id); }
  for (const [id, outline] of outlines) {
    const rect = bodies.get(id)!;
    outline.setAttrs({ x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top });
  }
  return { added, removed };
}

export function selectionStatus(snapshot: SelectionSnapshot): string {
  const count = snapshot.selected.size;
  return count || snapshot.tool === 'select' ? `${count} ${count === 1 ? 'node' : 'nodes'} selected` : '';
}

export interface SelectionToolbarElements {
  readonly pan: HTMLButtonElement;
  readonly select: HTMLButtonElement;
  readonly undo: HTMLButtonElement;
  readonly hint: HTMLElement;
  readonly status: HTMLElement;
}
export interface SelectionToolbarCallbacks {
  readonly setTool: (tool: 'pan' | 'select') => void;
  readonly undo?: () => void;
}
export function findSelectionToolbarElements(root: ParentNode = document): SelectionToolbarElements | undefined {
  const pan = root.querySelector<HTMLButtonElement>('[data-canvas-tool="pan"]');
  const select = root.querySelector<HTMLButtonElement>('[data-canvas-tool="select"]');
  const undo = root.querySelector<HTMLButtonElement>('[data-canvas-undo]');
  const hint = root.querySelector<HTMLElement>('[data-selection-hint]');
  const status = root.querySelector<HTMLElement>('[data-selection-status]');
  return pan && select && undo && hint && status ? { pan, select, undo, hint, status } : undefined;
}
/** Bind typed DOM controls without claiming gesture, focus, or undo ownership. */
export function bindSelectionToolbar(elements: SelectionToolbarElements, callbacks: SelectionToolbarCallbacks): () => void {
  const onPan = () => callbacks.setTool('pan');
  const onSelect = () => callbacks.setTool('select');
  const onUndo = () => callbacks.undo?.();
  elements.pan.addEventListener('click', onPan);
  elements.select.addEventListener('click', onSelect);
  elements.undo.addEventListener('click', onUndo);
  elements.undo.disabled = callbacks.undo === undefined;
  return () => {
    elements.pan.removeEventListener('click', onPan);
    elements.select.removeEventListener('click', onSelect);
    elements.undo.removeEventListener('click', onUndo);
  };
}
export function renderSelectionToolbar(elements: SelectionToolbarElements, snapshot: SelectionSnapshot): void {
  const pan = String(snapshot.tool === 'pan');
  const select = String(snapshot.tool === 'select');
  if (elements.pan.getAttribute('aria-pressed') !== pan) elements.pan.setAttribute('aria-pressed', pan);
  if (elements.select.getAttribute('aria-pressed') !== select) elements.select.setAttribute('aria-pressed', select);
  const hint = snapshot.tool === 'select'
    ? 'Drag to box-select. Shift adds or toggles. Space + drag pans.'
    : 'Pan: drag the canvas to pan or a card to move the selection.';
  if (elements.hint.textContent !== hint) elements.hint.textContent = hint;
  const status = selectionStatus(snapshot);
  if (elements.status.textContent !== status) elements.status.textContent = status;
}

export interface PointerWorldRectangle { readonly start: Point; readonly current: Point }

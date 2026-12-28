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
    ? 'Drag to box-select. Shift adds or toggles. To pan, hold Space and start dragging on empty canvas.'
    : 'Pan: drag the canvas to pan or a card to move the selection.';
  if (elements.hint.textContent !== hint) elements.hint.textContent = hint;
  const status = selectionStatus(snapshot);
  if (elements.status.textContent !== status) elements.status.textContent = status;
}

/** Keep the bulk action's name useful on compact layouts and expose its blocker in the DOM. */
export function renderSavedSelection(button: HTMLButtonElement, count: number, blockedReason: string, visible: boolean): void {
  const removable = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const label = `Remove from saved map (${removable})`;
  const feedback = button.closest('.experiment-shell')?.querySelector<HTMLElement>('[data-selection-blocker]');
  if (feedback) {
    const reason = visible ? blockedReason : '';
    if (feedback.textContent !== reason) feedback.textContent = reason;
    feedback.hidden = !reason;
  }
  button.hidden = !visible;
  button.disabled = Boolean(blockedReason) || removable === 0;
  button.setAttribute('aria-label', label);
  const visibleLabel = button.querySelector<HTMLElement>('.canvas-tool-label');
  if (visibleLabel) visibleLabel.textContent = `Remove (${removable})`;
  let visibleCount = button.querySelector<HTMLElement>('.canvas-tool-count');
  if (!visibleCount) {
    visibleCount = button.ownerDocument.createElement('span');
    visibleCount.className = 'canvas-tool-count';
    visibleCount.setAttribute('aria-hidden', 'true');
    button.append(visibleCount);
  }
  visibleCount.textContent = String(removable);
  if (blockedReason) {
    button.title = blockedReason;
    button.setAttribute('aria-description', blockedReason);
    button.setAttribute('data-hint', blockedReason);
  } else {
    button.removeAttribute('title');
    button.removeAttribute('aria-description');
    button.removeAttribute('data-hint');
  }
}

const MAX_REVIEW_NAMES = 40;

/** Fill a review body using text nodes only; cap name rendering for large selections. */
export function renderRemovalReview(container: HTMLElement, names: readonly string[], unconfirmed: number, protectedCount: number): string {
  const count = names.length;
  const title = `Remove ${count} saved ${count === 1 ? 'card' : 'cards'}?`;
  const safeCount = (value: number) => Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  const unverified = safeCount(unconfirmed);
  const protectedCards = safeCount(protectedCount);
  const doc = container.ownerDocument;
  container.replaceChildren();
  container.className = 'remembered-removal-review grid gap-3 text-sm text-nodel-fg';

  const heading = doc.createElement('h2');
  heading.className = 'm-0 text-lg font-semibold leading-tight';
  heading.textContent = title;
  container.append(heading);
  if (count >= 1 && count <= 3) {
    const name = doc.createElement('p');
    name.className = 'remembered-removal-review-name m-0 rounded-control border border-nodel-border bg-nodel-surface-raised px-3 py-2 font-semibold';
    name.textContent = names.join(', ');
    container.append(name);
  }
  const consequence = doc.createElement('p');
  consequence.className = 'remembered-removal-review-consequence m-0 text-nodel-muted';
  consequence.textContent = 'This removes saved positions, pins, sizes and connected wires from this browser only. ' +
    (count === 1 ? 'It does not delete the Nodel node or change its bindings.' : 'Nodel nodes and their bindings won’t change.');
  container.append(consequence);
  if (unverified > 0 || protectedCards > 0) {
    const notes = doc.createElement('p');
    notes.className = 'remembered-removal-review-notes m-0 text-nodel-muted';
    const messages: string[] = [];
    if (unverified > 0) messages.push(`${unverified} ${unverified === 1 ? 'card could' : 'cards could'} not be verified and may reappear if rediscovered.`);
    if (protectedCards > 0) messages.push(`${protectedCards} live or referenced ${protectedCards === 1 ? 'card will' : 'cards will'} be kept.`);
    notes.textContent = messages.join(' ');
    container.append(notes);
  }
  if (count > 3) {
    const details = doc.createElement('nodel-collapse');
    details.className = 'remembered-removal-review-names';
    details.setAttribute('label', `Review saved card names (${count})`);
    const list = doc.createElement('ul');
    list.className = 'remembered-removal-review-list';
    for (const name of names.slice(0, MAX_REVIEW_NAMES)) {
      const item = doc.createElement('li');
      item.textContent = name;
      list.append(item);
    }
    details.append(list);
    if (count > MAX_REVIEW_NAMES) {
      const remainder = doc.createElement('p');
      remainder.className = 'remembered-removal-review-remainder';
      remainder.textContent = `${count - MAX_REVIEW_NAMES} more names not shown.`;
      details.append(remainder);
    }
    container.append(details);
  }
  return title;
}

export interface PointerWorldRectangle { readonly start: Point; readonly current: Point }

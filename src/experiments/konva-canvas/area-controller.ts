import type Konva from 'konva';
import { createAreaEditor } from './area-editor';
import { createAreaLayer, type AreaHandle } from './area-layer';
import {
  decodeLayoutArea, MAX_LAYOUT_AREAS, MIN_LAYOUT_AREA_HEIGHT, MIN_LAYOUT_AREA_WIDTH, newAreaId, type LayoutArea
} from './layout-area';
import { SESSION_LAYOUT_MIN_SCALE, SESSION_LAYOUT_WORLD_LIMIT } from './session-layout';
import { exceededPointerSlop } from './socket-gesture';
import type { TopologyLayer } from './topology-layer';

type Point = { x: number; y: number };
type GestureMode = { kind: 'draw'; id: string } | { kind: 'edit'; handle: AreaHandle; before: LayoutArea };

interface Press {
  mode: GestureMode;
  origin: PointerEvent;
  point: Point;
  world: Point;
  transform: Konva.Transform;
  inverse: Konva.Transform;
  clientScale: Point;
  moved: boolean;
  draft: LayoutArea | undefined;
}

type EditorView = { kind: 'edit'; area: LayoutArea; before: LayoutArea | undefined } |
  { kind: 'list'; snapshot: ReadonlyMap<string, LayoutArea> };

interface AreaControllerOptions {
  records: () => ReadonlyMap<string, LayoutArea>;
  available: () => boolean;
  change: (before: LayoutArea | undefined, after: LayoutArea | undefined) => void;
  display: () => void;
  cameraChanged: () => void;
  notify: (message: string) => void;
  settled: () => void;
}

interface AreaController {
  layer: TopologyLayer;
  /** Only call for otherwise unclaimed background input. Point is in stage-screen pixels. */
  down(event: PointerEvent, point: Point): boolean;
  readonly busy: boolean;
  ownsEditorFocus(target: EventTarget | null): boolean;
  cancel(): boolean;
  refresh(): void;
  theme(): void;
  dispose(): void;
}

const limit = SESSION_LAYOUT_WORLD_LIMIT;
const staleMessage = 'This area changed elsewhere. Open it again to make changes.';
const clamp = (value: number, min = -limit, max = limit) => Math.max(min, Math.min(max, value));
const finitePoint = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const newArea = (id: string, x: number, y: number, width: number, height: number): LayoutArea =>
  ({ id, label: 'New area', colour: 'slate', x, y, width, height });

function sameArea(a: LayoutArea | undefined, b: LayoutArea | undefined): boolean {
  return a === b || (!!a && !!b && a.id === b.id && a.label === b.label && a.colour === b.colour &&
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function geometry(press: Press, point: Point): LayoutArea | undefined {
  if (!finitePoint(point)) return;
  const { mode, world } = press;
  if (mode.kind === 'draw') {
    const x1 = clamp(world.x), x2 = clamp(point.x), y1 = clamp(world.y), y2 = clamp(point.y);
    if (x1 !== x2 && y1 !== y2) return newArea(mode.id, Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    return;
  }
  const { before, handle } = mode;
  const dx = point.x - world.x, dy = point.y - world.y;
  if (!dx && !dy) return before;
  if (handle === 'label') {
    return { ...before, x: clamp(before.x + dx, -limit, limit - before.width), y: clamp(before.y + dy, -limit, limit - before.height) };
  }
  const west = handle.endsWith('w'), north = handle.startsWith('n');
  const right = before.x + before.width, bottom = before.y + before.height;
  const x = west ? clamp(before.x + dx, -limit, right - MIN_LAYOUT_AREA_WIDTH) : before.x;
  const y = north ? clamp(before.y + dy, -limit, bottom - MIN_LAYOUT_AREA_HEIGHT) : before.y;
  return { ...before, x, y,
    width: dx === 0 ? before.width : west ? right - x : clamp(right + dx, before.x + MIN_LAYOUT_AREA_WIDTH) - x,
    height: dy === 0 ? before.height : north ? bottom - y : clamp(bottom + dy, before.y + MIN_LAYOUT_AREA_HEIGHT) - y };
}

/** Area ink and pointer ownership only. The caller owns layout transactions and Undo. */
export function createAreaController(root: HTMLElement, stage: Konva.Stage, options: AreaControllerOptions): AreaController {
  const host = stage.container();
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const tool = root.querySelector<HTMLButtonElement>('[data-area-tool]');
  const list = root.querySelector<HTMLButtonElement>('[data-area-list]');
  let armed = false;
  let disposed = false;
  let selectedId: string | undefined;
  let press: Press | undefined;
  let view: EditorView | undefined;
  let frame: number | undefined;

  const available = () => !disposed && options.available();
  const current = (id: string) => options.records().get(id);

  const editor = createAreaEditor(root, {
    save(area) {
      if (press || view?.kind !== 'edit' || area.id !== view.area.id) return;
      const { before } = view;
      const validated = decodeLayoutArea(area);
      closeEditor(true);
      paint();
      if (validated) commit(before, validated);
    },
    remove(area) {
      if (press || view?.kind !== 'edit' || !view.before || area.id !== view.before.id) return;
      const { before } = view;
      closeEditor(true);
      selectedId = undefined;
      paint();
      commit(before, undefined);
    },
    cancel() { if (cancel()) host.focus({ preventScroll: true }); },
    edit(id) {
      const base = decodeLayoutArea(current(id));
      if (base) open(base, base);
    },
    locate,
    create() {
      if (!available() || press) return;
      if (!canCreate()) return;
      const scale = stage.scaleX();
      if (!(scale > 0) || stage.width() <= 0 || stage.height() <= 0) return;
      const center = stage.getAbsoluteTransform().copy().invert().point({ x: stage.width() / 2, y: stage.height() / 2 });
      if (!finitePoint(center)) return;
      const width = clamp(stage.width() * 0.6 / scale, MIN_LAYOUT_AREA_WIDTH, 320);
      const height = clamp(stage.height() * 0.6 / scale, MIN_LAYOUT_AREA_HEIGHT, 192);
      open(newArea(newAreaId(), clamp(center.x - width / 2, -limit, limit - width),
        clamp(center.y - height / 2, -limit, limit - height), width, height));
    }
  });
  // Mount the editor first so the layer can read its palette tokens.
  const ink = createAreaLayer(root, stage);

  function paint(records = options.records()): void {
    if (disposed) return;
    tool?.setAttribute('aria-pressed', String(armed || press?.mode.kind === 'draw'));
    list?.setAttribute('aria-expanded', String(view?.kind === 'list'));
    const draft = press?.draft ?? (view?.kind === 'edit' && !view.before ? view.area : undefined);
    const selection = press?.mode.kind === 'edit' && press.moved ? press.mode.before.id : selectedId;
    ink.update(records, selection, draft);
  }

  function closeEditor(restoreFocus = false): void {
    const returnToCanvas = restoreFocus && editor.element.contains(doc.activeElement);
    view = undefined;
    editor.close();
    if (returnToCanvas) host.focus({ preventScroll: true });
  }

  function focusName(select = false): void {
    const name = editor.element.querySelector<HTMLInputElement>('input[name="label"]');
    name?.focus({ preventScroll: true });
    if (select) name?.select();
  }

  function open(area: LayoutArea, before?: LayoutArea): void {
    if (!available() || press) return;
    armed = false;
    if (editor.visible && view?.kind === 'edit' && before && sameArea(view.before, before)) {
      focusName();
      paint();
      return;
    }
    options.display();
    if (!available()) return;
    view = { kind: 'edit', area, before };
    selectedId = before?.id;
    editor.open(area, before === undefined);
    paint();
    focusName(before === undefined);
  }

  function locate(id: string): void {
    const area = decodeLayoutArea(current(id));
    if (!area || !available() || press || stage.width() <= 0 || stage.height() <= 0) return;
    // Centre the requested annotation; only zoom out if it would not fit.
    const scale = Math.max(SESSION_LAYOUT_MIN_SCALE,
      Math.min(stage.scaleX(), stage.width() * 0.8 / area.width, stage.height() * 0.8 / area.height));
    const x = stage.width() / 2 - (area.x + area.width / 2) * scale;
    const y = stage.height() / 2 - (area.y + area.height / 2) * scale;
    closeEditor();
    selectedId = id;
    paint();
    if (stage.x() !== x || stage.y() !== y || stage.scaleX() !== scale || stage.scaleY() !== scale) {
      stage.scale({ x: scale, y: scale });
      stage.position({ x, y });
      options.cameraChanged();
    }
    host.focus({ preventScroll: true });
  }

  function canCreate(): boolean {
    if (options.records().size < MAX_LAYOUT_AREAS) return true;
    options.notify(`The layout is limited to ${MAX_LAYOUT_AREAS} areas.`);
    return false;
  }

  function commit(before: LayoutArea | undefined, after: LayoutArea | undefined): void {
    if (!available()) return;
    const id = (before ?? after)?.id;
    if (!id) return;
    if (!sameArea(current(id), before)) { options.notify(staleMessage); return; }
    if (!before && !canCreate()) return;
    if (!sameArea(before, after)) options.change(before, after);
  }

  function gestureCurrent(owner: Press): boolean {
    if (!available()) return false;
    const matrix = stage.getAbsoluteTransform().getMatrix();
    return owner.transform.getMatrix().every((value, index) => value === matrix[index]);
  }

  function worldAt(owner: Press, event: PointerEvent): Point {
    // Use the down-time DOM and camera basis. Status/layout changes can move
    // the scene host in the document without moving the pointer.
    return owner.inverse.point({
      x: owner.point.x + (event.clientX - owner.origin.clientX) * owner.clientScale.x,
      y: owner.point.y + (event.clientY - owner.origin.clientY) * owner.clientScale.y
    });
  }

  function release(owner: Press): void {
    press = undefined;
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    frame = undefined;
    win.removeEventListener('pointermove', move, true);
    win.removeEventListener('pointerup', up, true);
    win.removeEventListener('pointercancel', abort, true);
    win.removeEventListener('blur', blur);
    host.removeEventListener('lostpointercapture', lostCapture);
    const id = owner.origin.pointerId;
    if (host.hasPointerCapture?.(id)) {
      try { host.releasePointerCapture(id); } catch { /* Pointer already ended. */ }
    }
    // Let the release finish editing/canceling before the caller resumes
    // deferred work. If another press already owns the canvas, it will retry.
    queueMicrotask(() => { if (!press) options.settled(); });
  }

  function abort(event?: PointerEvent): void {
    if (!press || (event && event.pointerId !== press.origin.pointerId)) return;
    release(press);
    paint();
  }

  function blur(): void { abort(); }
  function lostCapture(event: PointerEvent): void { if (event.target === host) abort(event); }

  function checkBase(owner: Press): boolean {
    const { mode } = owner;
    return mode.kind === 'draw' ? !current(mode.id) : sameArea(current(mode.before.id), mode.before);
  }

  function prepare(owner: Press, event: PointerEvent): boolean {
    event.preventDefault();
    event.stopPropagation();
    if (!gestureCurrent(owner)) { abort(event); return false; }
    if (!checkBase(owner)) { refresh(); return false; }
    if (!owner.moved && exceededPointerSlop(owner.origin, event)) {
      owner.moved = true;
      closeEditor();
    }
    return true;
  }

  function move(event: PointerEvent): void {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId || !prepare(owner, event) || !owner.moved) return;
    const next = geometry(owner, worldAt(owner, event));
    if (sameArea(owner.draft, next)) return;
    owner.draft = next;
    frame ??= win.requestAnimationFrame(() => {
      frame = undefined;
      paint();
    });
  }

  function up(event: PointerEvent): void {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId || !prepare(owner, event)) return;
    if (event.button !== owner.origin.button) { abort(event); return; }
    const { mode } = owner;
    const world = worldAt(owner, event);
    release(owner);
    if (owner.moved) {
      const after = decodeLayoutArea(geometry(owner, world));
      if (mode.kind === 'draw') {
        paint();
        if (after && canCreate()) open(after);
        else if (!after) options.notify(`Draw an area at least ${MIN_LAYOUT_AREA_WIDTH} × ${MIN_LAYOUT_AREA_HEIGHT} in map units.`);
      } else {
        selectedId = mode.before.id;
        paint();
        if (after) commit(mode.before, after);
      }
    } else {
      const releaseTarget = doc.elementFromPoint?.(event.clientX, event.clientY);
      const hit = (releaseTarget === undefined || stage.getContent().contains(releaseTarget)) && ink.hit(world);
      if (mode.kind === 'edit' && mode.handle === 'label' && hit && hit.id === mode.before.id && hit.handle === 'label') open(mode.before, mode.before);
      else paint();
    }
  }

  function down(event: PointerEvent, point: Point): boolean {
    if (!event.isPrimary || event.button !== 0 || press || !available() || !finitePoint(point)) return false;
    const rect = stage.getContent().getBoundingClientRect();
    const clientScale = { x: stage.width() / rect.width, y: stage.height() / rect.height };
    if (!finitePoint(clientScale) || clientScale.x <= 0 || clientScale.y <= 0) return false;
    const transform = stage.getAbsoluteTransform().copy();
    const inverse = transform.copy().invert();
    const world = inverse.point(point);
    if (!finitePoint(world)) return false;
    let mode: GestureMode;
    if (armed) {
      if (!canCreate()) { cancel(); return false; }
      mode = { kind: 'draw', id: newAreaId() };
    } else {
      const hit = ink.hit(world);
      const before = hit && decodeLayoutArea(current(hit.id));
      if (!hit || !before) return false;
      mode = { kind: 'edit', before, handle: hit.handle };
    }
    armed = false;
    press = { mode, origin: event, point, world, transform, inverse, clientScale, moved: false, draft: undefined };
    win.addEventListener('pointermove', move, { capture: true, passive: false });
    win.addEventListener('pointerup', up, true);
    win.addEventListener('pointercancel', abort, true);
    win.addEventListener('blur', blur);
    host.addEventListener('lostpointercapture', lostCapture);
    // A synthetic pointer cannot be captured. The active window listeners
    // also give us a fallback if the host loses its DOM connection at down.
    if (event.isTrusted) {
      try { host.setPointerCapture(event.pointerId); } catch { /* Pointer is no longer capturable. */ }
    }
    paint();
    return true;
  }

  function clearInteraction(): boolean {
    const handled = armed || !!press || !!view || editor.visible || selectedId !== undefined;
    if (press) release(press);
    armed = false;
    closeEditor();
    selectedId = undefined;
    return handled;
  }

  function cancel(): boolean {
    if (disposed) return false;
    const handled = clearInteraction();
    if (handled) paint();
    return handled;
  }

  function refresh(): void {
    if (disposed) return;
    const allowed = available();
    const records = options.records();
    for (const button of [tool, list]) if (button) button.disabled = button.hidden = !allowed;
    if (!allowed) clearInteraction();
    else {
      const stale = (press && !checkBase(press)) || (view?.kind === 'edit' && !sameArea(records.get(view.area.id), view.before));
      if (stale) { clearInteraction(); options.notify(staleMessage); }
      if (selectedId && !records.has(selectedId)) selectedId = undefined;
      if (view?.kind === 'list' && (records.size !== view.snapshot.size ||
        [...view.snapshot].some(([id, area]) => !sameArea(records.get(id), area)))) {
        view.snapshot = new Map(records);
        editor.list(records);
      }
    }
    paint(records);
  }

  function toggleTool(): void {
    if (!available() || press) return;
    const next = !armed;
    clearInteraction();
    armed = next && canCreate();
    paint();
  }

  function openList(): void {
    if (!available() || press) return;
    clearInteraction();
    options.display();
    if (!available()) return;
    const records = options.records();
    view = { kind: 'list', snapshot: new Map(records) };
    editor.list(records);
    paint(records);
    editor.element.querySelector('button')?.focus({ preventScroll: true });
  }

  tool?.addEventListener('click', toggleTool);
  list?.addEventListener('click', openList);
  // Clear any leftover preview if the editor closes after a rejected action.
  const visibility = new MutationObserver(() => {
    if (view && !editor.visible) cancel();
  });
  visibility.observe(editor.element, { attributes: true, attributeFilter: ['hidden'] });
  refresh();
  return {
    layer: ink.layer,
    down,
    get busy() { return press !== undefined; },
    ownsEditorFocus(target) { return !press && editor.visible && target instanceof win.Node && editor.element.contains(target); },
    cancel,
    refresh,
    theme() { if (!disposed) ink.theme(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      visibility.disconnect();
      clearInteraction();
      tool?.removeEventListener('click', toggleTool);
      list?.removeEventListener('click', openList);
      editor.dispose();
      ink.dispose();
    }
  };
}

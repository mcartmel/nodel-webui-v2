// @vitest-environment jsdom
import type Konva from 'konva';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAreaController } from '../src/experiments/konva-canvas/area-controller';
import { createAreaLayer } from '../src/experiments/konva-canvas/area-layer';
import type { LayoutArea } from '../src/experiments/konva-canvas/layout-area';

vi.mock('../src/experiments/konva-canvas/area-layer', () => ({ createAreaLayer: vi.fn() }));
vi.mock('../src/experiments/konva-canvas/canvas-controls', () => ({ glyph: () => document.createElement('span') }));

const base = { id: 'area_1', label: 'Meeting room', colour: 'blue', x: 100, y: 120, width: 200, height: 140 } as const;
const active: ReturnType<typeof createAreaController>[] = [];

function pointer(type: string, init: PointerEventInit): PointerEvent {
  return Object.assign(new MouseEvent(type, { button: 0, bubbles: true, cancelable: true, ...init }), {
    pointerId: init.pointerId ?? 1, pointerType: init.pointerType ?? 'mouse', isPrimary: init.isPrimary ?? true
  }) as PointerEvent;
}

function fixture(initial: readonly LayoutArea[] = []) {
  const root = document.createElement('section');
  const host = document.createElement('div');
  host.tabIndex = 0;
  const content = document.createElement('div');
  host.append(content);
  const tool = document.createElement('button');
  const list = document.createElement('button');
  tool.dataset.areaTool = '';
  list.dataset.areaList = '';
  root.append(host, tool, list);
  document.body.append(root);
  const rect = new DOMRect(100, 200, 1600, 1200);
  vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(rect);

  // Stage coordinates use half the DOM size and the world transform doubles
  // those stage coordinates. Nonzero translation guards against conflating them.
  let camera = { x: -20, y: -40, scale: 2 };
  const stage = {
    container: () => host, getContent: () => content,
    width: () => 800, height: () => 600,
    x: () => camera.x, y: () => camera.y,
    scaleX: () => camera.scale, scaleY: () => camera.scale,
    scale: ({ x }: { x: number }) => { camera.scale = x; },
    position: ({ x, y }: { x: number; y: number }) => { camera = { ...camera, x, y }; },
    getAbsoluteTransform() {
      const { scale, x, y } = camera;
      return { getMatrix: () => [scale, 0, 0, scale, x, y], copy: this.getAbsoluteTransform.bind(this),
        invert: () => ({ point: (p: { x: number; y: number }) => ({ x: (p.x - x) / scale, y: (p.y - y) / scale }) }) };
    }
  };

  const update = vi.fn();
  const hit = vi.fn<ReturnType<typeof createAreaLayer>['hit']>();
  const dispose = vi.fn();
  vi.mocked(createAreaLayer).mockReturnValue({ layer: {} as ReturnType<typeof createAreaLayer>['layer'], update, hit, dispose, theme: vi.fn() });
  const records = new Map(initial.map(area => [area.id, area]));
  const display = vi.fn();
  const cameraChanged = vi.fn();
  const notify = vi.fn();
  const settled = vi.fn();
  let allowed = true;
  const change = vi.fn((before: LayoutArea | undefined, after: LayoutArea | undefined) => {
    if (after) records.set(after.id, after);
    else if (before) records.delete(before.id);
    controller.refresh();
  });
  const controller = createAreaController(root, stage as unknown as Konva.Stage, {
    records: () => records, available: () => allowed, change, display, cameraChanged, notify, settled
  });
  active.push(controller);

  const eventAt = (type: string, x: number, y: number, pointerId = 1) => pointer(type, {
    pointerId,
    clientX: rect.x + (x * camera.scale + camera.x) * 2,
    clientY: rect.y + (y * camera.scale + camera.y) * 2
  });
  const down = (x: number, y: number) => controller.down(eventAt('pointerdown', x, y),
    { x: x * camera.scale + camera.x, y: y * camera.scale + camera.y });
  const dispatch = (type: string, x: number, y: number, pointerId = 1, target: EventTarget = window) =>
    target.dispatchEvent(eventAt(type, x, y, pointerId));
  const editor = root.querySelector<HTMLElement>('.canvas-area-editor')!;
  const name = editor.querySelector<HTMLInputElement>('[name="label"]')!;
  const submit = () => editor.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  const button = (label: string) => [...editor.querySelectorAll('button')].find(n => n.textContent === label)!;
  return { controller, host, tool, list, editor, name, submit, button, records, display, notify, cameraChanged, change, settled,
    update, dispose, hit, down, dispatch, stage, rect, setAllowed: (value: boolean) => { allowed = value; } };
}

afterEach(() => {
  for (const controller of active.splice(0)) controller.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('area controller', () => {
  it.each([[100, 100, 230, 200], [230, 100, 100, 200], [100, 200, 230, 100], [230, 200, 100, 100]])(
    'draws from (%i, %i) to (%i, %i) and commits only after accepting the editor', (x1, y1, x2, y2) => {
      const f = fixture();
      expect(f.down(x1, y1)).toBe(false);
      f.tool.click();
      expect(f.tool.getAttribute('aria-pressed')).toBe('true');
      expect(f.down(x1, y1)).toBe(true);
      expect(f.controller.busy).toBe(true);
      expect(f.down(x1, y1)).toBe(false);
      f.dispatch('pointermove', (x1 + x2) / 2, (y1 + y2) / 2);
      // Release can beat the pending frame, or be the only movement event.
      f.dispatch('pointerup', x2, y2);
      expect(f.controller.busy).toBe(false);
      expect(f.tool.getAttribute('aria-pressed')).toBe('false');
      expect(f.change).not.toHaveBeenCalled();
      expect(f.editor.hidden).toBe(false);
      expect(document.activeElement).toBe(f.name);
      f.name.value = 'New floor';
      f.submit();
      expect(f.change).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({
        id: expect.stringMatching(/^[a-f0-9]{32}$/), label: 'New floor', x: 100, y: 100, width: 130, height: 100
      }));
      expect(f.editor.hidden).toBe(true);
      expect(f.display).toHaveBeenCalledOnce();
      expect(f.cameraChanged).not.toHaveBeenCalled();
    });

  it('passes area interiors through and resumes deferred work after a short label press without writing', async () => {
    const f = fixture([base]);
    expect(f.down(200, 180)).toBe(false);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    expect(f.hit).toHaveBeenLastCalledWith({ x: 110, y: 130 });
    f.settled.mockImplementation(() => {
      expect(f.controller.busy).toBe(false);
      expect(f.editor.hidden).toBe(false);
    });
    f.dispatch('pointerup', 111, 130);
    expect(f.settled).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.settled).toHaveBeenCalledOnce();
    expect(f.editor.hidden).toBe(false);
    expect(f.name.value).toBe(base.label);
    expect(f.change).not.toHaveBeenCalled();
    expect(f.controller.cancel()).toBe(true);
    expect(f.controller.cancel()).toBe(false);
    expect(f.editor.hidden).toBe(true);
  });

  it('consumes a too-small drawing without creating a record and lets the user rearm', () => {
    const f = fixture();
    f.tool.click();
    expect(f.down(100, 100)).toBe(true);
    f.dispatch('pointerup', 179, 200);
    expect(f.editor.hidden).toBe(true);
    expect(f.change).not.toHaveBeenCalled();
    expect(f.notify).toHaveBeenCalledOnce();
    expect(f.down(100, 100)).toBe(false);
    f.tool.click();
    expect(f.down(100, 100)).toBe(true);
    f.dispatch('pointerup', 180, 148);
    expect(f.editor.hidden).toBe(false);
  });

  it('previews at most once per frame and commits only the final pointer, in the press-time DOM basis', async () => {
    vi.useFakeTimers();
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    f.rect.x -= 75; // Element reflow; physical pointer coordinates haven't changed.
    const dispatchAtOriginalRect = (type: string, x: number, y: number) =>
      window.dispatchEvent(pointer(type, { clientX: 100 + (x * 2 - 20) * 2, clientY: 200 + (y * 2 - 40) * 2 }));
    f.update.mockClear();
    dispatchAtOriginalRect('pointermove', 130, 160);
    dispatchAtOriginalRect('pointermove', 140, 180);
    expect(f.update).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(f.update).toHaveBeenCalledExactlyOnceWith(f.records, base.id, { ...base, x: 130, y: 170 });
    expect(f.change).not.toHaveBeenCalled();
    expect(f.settled).not.toHaveBeenCalled();
    f.settled.mockImplementation(() => {
      expect(f.controller.busy).toBe(false);
      expect(f.change).toHaveBeenCalledOnce();
    });
    dispatchAtOriginalRect('pointerup', 160, 200);
    expect(f.change).toHaveBeenCalledExactlyOnceWith(base, { ...base, x: 150, y: 190 });
    expect(f.change.mock.calls[0]?.every(Object.isFrozen)).toBe(true);
    expect(f.cameraChanged).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.settled).toHaveBeenCalledOnce();
  });

  it.each([
    ['nw', { x: 120, y: 150, width: 180, height: 110 }], ['ne', { x: 100, y: 150, width: 220, height: 110 }],
    ['sw', { x: 120, y: 120, width: 180, height: 170 }], ['se', { x: 100, y: 120, width: 220, height: 170 }]
  ] as const)('resizes %s without moving the opposite corner or losing the grab offset', (handle, geometry) => {
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle });
    const fromX = handle.endsWith('w') ? base.x + 1 : base.x + base.width + 1;
    const fromY = handle.startsWith('n') ? base.y + 1 : base.y + base.height + 1;
    expect(f.down(fromX, fromY)).toBe(true);
    f.dispatch('pointerup', fromX + 20, fromY + 30);
    expect(f.change).toHaveBeenCalledExactlyOnceWith(base, { ...base, ...geometry });
  });

  it('cleans up capture loss, pointercancel, external cancel, and ignores another pointer', () => {
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    f.dispatch('pointercancel', 140, 160, 2);
    expect(f.controller.busy).toBe(true);
    f.dispatch('lostpointercapture', 140, 160, 1, f.host);
    expect(f.controller.busy).toBe(false);
    f.dispatch('pointerup', 150, 200);
    expect(f.down(110, 130)).toBe(true);
    f.dispatch('pointercancel', 140, 160);
    expect(f.controller.busy).toBe(false);
    expect(f.down(110, 130)).toBe(true);
    expect(f.controller.cancel()).toBe(true);
    f.dispatch('pointerup', 150, 200);
    expect(f.change).not.toHaveBeenCalled();
    expect(f.editor.hidden).toBe(true);
  });

  it.each<{ via: string; end: (f: ReturnType<typeof fixture>) => void }>([
    { via: 'pointer cancellation', end: f => { f.dispatch('pointercancel', 140, 160); } },
    { via: 'lost capture', end: f => { f.dispatch('lostpointercapture', 140, 160, 1, f.host); } },
    { via: 'window blur', end: () => { window.dispatchEvent(new Event('blur')); } },
    { via: 'explicit cancel', end: f => { f.controller.cancel(); } },
    { via: 'availability change', end: f => { f.setAllowed(false); f.controller.refresh(); } },
    { via: 'stale base', end: f => { f.records.delete(base.id); f.controller.refresh(); } },
    { via: 'camera change', end: f => { f.stage.position({ x: 100, y: 100 }); f.dispatch('pointerup', 140, 160); } },
    { via: 'disposal', end: f => { f.controller.dispose(); } }
  ])('resumes deferred work exactly once after $via', async ({ end }) => {
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    f.dispatch('pointermove', 140, 160);
    f.dispatch('pointercancel', 140, 160, 2);
    await Promise.resolve();
    expect(f.controller.busy).toBe(true);
    expect(f.settled).not.toHaveBeenCalled();
    f.settled.mockImplementation(() => { expect(f.controller.busy).toBe(false); });
    end(f);
    f.dispatch('pointerup', 150, 200);
    expect(f.settled).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.settled).toHaveBeenCalledOnce();
    expect(f.change).not.toHaveBeenCalled();
  });

  it('keeps deferred work paused if a new press is already active', async () => {
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    expect(f.controller.cancel()).toBe(true);
    expect(f.down(110, 130)).toBe(true);
    await Promise.resolve();
    expect(f.settled).not.toHaveBeenCalled();
    expect(f.controller.cancel()).toBe(true);
    await Promise.resolve();
    expect(f.settled).toHaveBeenCalledOnce();
  });

  it('does not overwrite records changed during a press or while a form is open', () => {
    const mutable = { ...base };
    const f = fixture([mutable]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    Object.assign(mutable, { x: 120 });
    f.dispatch('pointerup', 150, 200);
    expect(f.controller.busy).toBe(false);
    expect(f.notify).toHaveBeenCalledOnce();
    expect(f.change).not.toHaveBeenCalled();
    f.list.click();
    f.button('Edit').click();
    f.name.value = 'Edited here';
    f.records.set(base.id, { ...base, label: 'Changed elsewhere' });
    f.submit(); // No refresh before submission; the commit itself must recheck.
    expect(f.notify).toHaveBeenCalledTimes(2);
    expect(f.change).not.toHaveBeenCalled();
  });

  it('does not commit net-zero movement, and cancels rather than mixing different camera bases', () => {
    const f = fixture([base]);
    f.hit.mockReturnValue({ id: base.id, handle: 'label' });
    expect(f.down(110, 130)).toBe(true);
    f.dispatch('pointermove', 140, 160);
    f.dispatch('pointerup', 110, 130);
    expect(f.editor.hidden).toBe(true);
    expect(f.change).not.toHaveBeenCalled();
    expect(f.down(110, 130)).toBe(true);
    f.stage.position({ x: 100, y: 100 });
    f.dispatch('pointerup', 150, 160);
    expect(f.controller.busy).toBe(false);
    expect(f.change).not.toHaveBeenCalled();
  });

  it('emits a single deletion against the original area even after unsaved editor changes', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const f = fixture([base]);
    f.list.click();
    f.button('Edit').click();
    f.name.value = 'Unsaved name';
    f.editor.querySelector<HTMLButtonElement>('[data-colour="rose"]')!.click();
    f.button('Delete area').click();
    expect(f.change).toHaveBeenCalledExactlyOnceWith(base, undefined);
    expect(f.records.size).toBe(0);
  });

  it('provides a default-create button and explicit Locate; availability gates toolbar and writes', () => {
    const f = fixture([{ ...base, x: 1000, y: 2000 }]);
    f.list.click();
    expect(f.list.getAttribute('aria-expanded')).toBe('true');
    f.button('Locate').click();
    expect(f.cameraChanged).toHaveBeenCalledOnce();
    expect(f.stage.x()).toBe(400 - 1100 * 2);
    expect(f.stage.y()).toBe(300 - 2070 * 2);
    expect(f.editor.hidden).toBe(true);
    f.list.click();
    f.button('Create area').click();
    expect(f.editor.hidden).toBe(false);
    expect(f.update.mock.lastCall?.[2]).toEqual(expect.objectContaining({ x: 980, y: 1980, width: 240, height: 180 }));
    f.setAllowed(false);
    f.submit();
    expect(f.change).not.toHaveBeenCalled();
    f.controller.refresh();
    expect(f.list.hidden && f.list.disabled && f.tool.hidden && f.tool.disabled).toBe(true);
    expect(f.down(1000, 2000)).toBe(false);
    f.controller.dispose();
    expect(f.dispose).toHaveBeenCalledOnce();
  });

  it.each(['Escape', 'Close button'])('returns focus to the canvas when the Areas list closes via %s', via => {
    const f = fixture([base]);
    f.list.click();
    const close = f.editor.querySelector<HTMLButtonElement>('[aria-label="Close area editor"]')!;
    expect(document.activeElement).toBe(close);
    if (via === 'Escape') close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    else close.click();
    expect(f.editor.hidden).toBe(true);
    expect(f.list.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(f.host);
    expect(f.settled).not.toHaveBeenCalled();
  });

  it('clears the draft and preview when the editor header closes', () => {
    const f = fixture();
    f.list.click();
    f.button('Create area').click();
    f.editor.querySelector<HTMLButtonElement>('[aria-label="Close area editor"]')!.click();
    expect(f.editor.hidden).toBe(true);
    expect(document.activeElement).toBe(f.host);
    expect(f.update).toHaveBeenLastCalledWith(f.records, undefined, undefined);
    expect(f.change).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Konva from 'konva';
import { createAreaLayer } from '../src/experiments/konva-canvas/area-layer';
import type { LayoutArea } from '../src/experiments/konva-canvas/layout-area';

vi.mock('konva', async () => ({ default: (await import('konva/lib/index.js')).default }));

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({
    measureText: (text: string) => ({ width: 7 * text.length }),
    getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4) })
  }, { get: (target, prop): unknown => (Reflect.get(target, prop) as unknown) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D);
});
afterEach(() => vi.restoreAllMocks());

class Camera {
  tx = 0;
  ty = 0;
  zoom = 1;
  viewportWidth = 500;
  viewportHeight = 400;
  handlers = new Map<string, Set<() => void>>();
  on(events: string, callback: () => void) {
    for (const event of events.split(' ')) {
      const name = event.split('.')[0]!;
      const handlers = this.handlers.get(name) ?? new Set();
      handlers.add(callback);
      this.handlers.set(name, handlers);
    }
  }
  off(namespace: string) {
    if (namespace === '.areaLayer') this.handlers.clear();
  }
  emit(name: string) { for (const callback of this.handlers.get(name) ?? []) callback(); }
  x() { return this.tx; }
  y() { return this.ty; }
  scaleX() { return this.zoom; }
  width() { return this.viewportWidth; }
  height() { return this.viewportHeight; }
}

const area = (id: string, x = 10, y = 20): LayoutArea => ({ id, label: id, colour: 'blue', x, y, width: 120, height: 64 });
const map = (...areas: LayoutArea[]) => new Map(areas.map(row => [row.id, row]));
const paint = (renderer: ReturnType<typeof createAreaLayer>) => {
  const operations: Array<{ kind: string; args: unknown[] }> = [];
  const native = new Proxy({
    fillRect: (...args: unknown[]) => operations.push({ kind: 'fillRect', args }),
    strokeRect: (...args: unknown[]) => operations.push({ kind: 'strokeRect', args }),
    fillText: (...args: unknown[]) => operations.push({ kind: 'fillText', args })
  }, { get: (target, prop): unknown => Reflect.get(target, prop) ?? (() => undefined) });
  const shape = renderer.layer.findOne('.topology-area-paint') as Konva.Shape;
  const sceneFunc = shape.getAttr('sceneFunc') as (context: Konva.Context, shape: Konva.Shape) => void;
  sceneFunc({ _context: native } as unknown as Konva.Context, shape);
  return operations;
};

describe('Konva visual area layer', () => {
  it('is a non-listening visual layer and reports only the painted label and selected handles', () => {
    const root = document.createElement('div');
    const editor = document.createElement('div');
    editor.className = 'canvas-area-editor';
    editor.style.setProperty('--area-blue', '37 99 235');
    root.append(editor);
    const camera = new Camera();
    const renderer = createAreaLayer(root, camera as unknown as Konva.Stage);
    renderer.update(map(area('one')), 'one');

    expect(renderer.layer.listening()).toBe(false);
    expect(renderer.hit({ x: 10, y: 20 })).toEqual({ id: 'one', handle: 'nw' });
    expect(renderer.hit({ x: 35, y: 28 })).toEqual({ id: 'one', handle: 'label' });
    expect(renderer.hit({ x: 70, y: 60 })).toBeUndefined(); // Area body remains transparent to input.
    expect(renderer.hit({ x: 130, y: 84 })).toEqual({ id: 'one', handle: 'se' });
    renderer.dispose();
    expect(camera.handlers.size).toBe(0);
  });

  it('uses CSS-pixel label and handle sizes at camera zoom and culls labels outside the world viewport', () => {
    const root = document.createElement('div');
    const camera = new Camera();
    camera.zoom = 2;
    camera.tx = -40;
    camera.ty = -20;
    const renderer = createAreaLayer(root, camera as unknown as Konva.Stage);
    renderer.update(map(area('visible', 30, 10), area('offscreen', 800, 800)), 'visible');

    // 7 screen-pixel inset at scale 2; selected handle radius is 8 screen px.
    expect(renderer.hit({ x: 40, y: 15 })).toEqual({ id: 'visible', handle: 'label' });
    expect(renderer.hit({ x: 26, y: 10 })).toEqual({ id: 'visible', handle: 'nw' });
    renderer.update(map(area('visible', 30, 10), area('offscreen', 800, 800)), 'offscreen');
    expect(renderer.hit({ x: 800, y: 800 })).toBeUndefined(); // A culled selected area cannot own its invisible handle.
    renderer.update(map(area('visible', 30, 10), area('offscreen', 800, 800)), 'visible');
    const texts = paint(renderer).filter(operation => operation.kind === 'fillText');
    expect(texts[0]?.args).toEqual(['visible', 33.5, 13.5, 24.5]); // 49 screen px rendered as 24.5 world units.
    expect(renderer.hit({ x: 808, y: 808 })).toBeUndefined();

    const tiny = { ...area('tiny', 50, 30), width: 9 };
    renderer.update(map(tiny));
    expect(paint(renderer).some(operation => operation.kind === 'fillText')).toBe(false);
    expect(renderer.hit({ x: 54, y: 34 })).toBeUndefined(); // Too narrow to draw legibly, so no phantom hit.

    renderer.update(map(area('visible', 30, 10), area('offscreen', 800, 800)), 'visible');
    camera.tx = -1_600;
    camera.ty = -1_600;
    camera.emit('xChange');
    expect(renderer.hit({ x: 808, y: 808 })).toEqual({ id: 'offscreen', handle: 'label' });
    renderer.dispose();
  });

  it('lets a draft replace its saved record and protects overlapping labels deterministically', () => {
    const root = document.createElement('div');
    const renderer = createAreaLayer(root, new Camera() as unknown as Konva.Stage);
    const saved = area('same', 10, 20);
    const draft = { ...saved, label: 'Draft', x: 200, y: 100 };
    renderer.update(map(saved, area('overlap', 15, 20)), 'same', draft);
    expect(renderer.hit({ x: 210, y: 110 })).toEqual({ id: 'same', handle: 'label' });
    expect(renderer.hit({ x: 18, y: 28 })).toBeUndefined(); // Selected draft supersedes saved placement.
    expect(renderer.hit({ x: 48, y: 30 })).toEqual({ id: 'overlap', handle: 'label' });
    renderer.update(map(saved), 'same');
    expect(renderer.hit({ x: 30, y: 30 })).toEqual({ id: 'same', handle: 'label' });
    renderer.dispose();
  });

  it('paints every opaque fill before any label so an overlapping area cannot hide clickable text', () => {
    const root = document.createElement('div');
    const renderer = createAreaLayer(root, new Camera() as unknown as Konva.Stage);
    // B's opaque rectangle covers A's label, while the two label rectangles
    // overlap so deterministic collision suppression leaves A as the owner.
    renderer.update(map(area('a', 10, 20), area('b', 5, 15)));
    const operations = paint(renderer);
    const firstText = operations.findIndex(operation => operation.kind === 'fillText');
    expect(firstText).toBeGreaterThan(0);
    expect(operations.slice(0, firstText).every(operation => operation.kind === 'fillRect' || operation.kind === 'strokeRect')).toBe(true);
    expect(operations.slice(firstText).filter(operation => operation.kind === 'fillText').map(operation => operation.args[0])).toEqual(['a']);
    expect(renderer.hit({ x: 18, y: 28 })).toEqual({ id: 'a', handle: 'label' });
    renderer.dispose();
  });

  it('does not let a zero-width label at overview zoom claim a hit over an overlapping visible label', () => {
    const root = document.createElement('div');
    const camera = new Camera();
    camera.zoom = .125;
    const renderer = createAreaLayer(root, camera as unknown as Konva.Stage);
    const narrow = { ...area('a-narrow', 100, 100), width: 100, height: 100 };
    const wide = { ...area('b-wide', 100, 100), width: 400, height: 100 };
    renderer.update(map(narrow, wide));

    // At 0.125x, the narrow area's 100 world units cannot fit two 56-unit
    // screen-pixel insets. Its zero-width label is not visible or hittable.
    expect(renderer.hit({ x: 156, y: 156 })).toEqual({ id: 'b-wide', handle: 'label' });
    renderer.dispose();
  });
});

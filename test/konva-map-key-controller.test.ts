import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountMapKey } from '../src/experiments/konva-canvas/map-key-controller';

describe('floating map key controller', () => {
  let root: HTMLElement;
  let panel: HTMLElement;
  let controller: ReturnType<typeof mountMapKey>;
  let resize: () => void;
  const observe = vi.fn();
  const disconnect = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    });
    document.body.replaceChildren();
    root = document.createElement('main');
    panel = document.createElement('div');
    panel.innerHTML = '<ul><li class="canvas-map-key-item" data-hint="first" aria-describedby="d1">First</li><li class="canvas-map-key-item" data-hint="second" aria-describedby="d2">Second</li></ul>';
    root.append(document.createElement('p'));
    document.body.append(root);
    controller = mountMapKey(root, panel, () => undefined);
  });
  afterEach(() => { controller.dispose(); vi.unstubAllGlobals(); });

  it('opens independently, maintains one roving stop, consumes Escape and disposes', () => {
    const trigger = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
    const rows = [...panel.querySelectorAll<HTMLElement>('.canvas-map-key-item')];
    trigger.click();
    expect(panel.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(rows.map(row => row.tabIndex)).toEqual([0, -1]);
    rows[0]!.focus();
    rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(rows[1]);
    expect(rows.map(row => row.tabIndex)).toEqual([-1, 0]);
    const escape = () => rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('second');
    expect(escape()).toBe(false);
    expect(panel.hidden).toBe(false);
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    expect(rows[1]!.getAttribute('aria-describedby')).toBe('d2');
    expect(escape()).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    controller.dispose();
    expect(root.querySelector('.canvas-bottom-left-stack')).toBeNull();
  });

  it('does not close for non-overlapping panels or reopen after an inspector overlap ends', () => {
    const trigger = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
    const discovery = document.createElement('div');
    discovery.className = 'discovery-panel';
    root.append(discovery);
    Object.defineProperty(panel, 'getBoundingClientRect', { value: () => rect(0, 0, 280, 200) });
    Object.defineProperty(discovery, 'getBoundingClientRect', { value: () => rect(400, 0, 100, 100) });
    trigger.click();
    discovery.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(panel.hidden).toBe(false);
    const inspector = document.createElement('div');
    inspector.className = 'canvas-binding-chooser';
    root.append(inspector);
    Object.defineProperty(inspector, 'getBoundingClientRect', { value: () => rect(0, 0, 100, 100) });
    controller.checkOverlap();
    expect(panel.hidden).toBe(true);
    inspector.hidden = true;
    controller.checkOverlap();
    expect(panel.hidden).toBe(true);
    controller.dispose();
  });

  it('conceals an obstructed closed trigger and unhides it when Discovery shrinks', () => {
    const trigger = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
    const discovery = document.createElement('div');
    discovery.className = 'discovery-panel';
    const discoveryToggle = document.createElement('button');
    discoveryToggle.setAttribute('data-discovery-toggle', '');
    let height = 200;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(10, 550, 40, 40));
    vi.spyOn(discovery, 'getBoundingClientRect').mockImplementation(() => rect(10, 62, 384, height));
    root.append(discovery, discoveryToggle);
    root.dispatchEvent(new Event('canvas-discovery-panel-toggle'));
    expect(observe).toHaveBeenCalledWith(discovery, { box: 'border-box' });
    trigger.focus();
    height = 520;
    resize();
    expect(trigger.classList.contains('is-obstructed')).toBe(true);
    expect(document.activeElement).toBe(discoveryToggle);
    trigger.click();
    expect(panel.hidden).toBe(true);
    height = 200;
    resize();
    expect(trigger.classList.contains('is-obstructed')).toBe(false);
    expect(panel.hidden).toBe(true);
  });

  it.each(['discovery-panel', 'canvas-binding-chooser'])('returns owned row focus on %s resize, without moving outside focus', className => {
    const trigger = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
    const row = panel.querySelector<HTMLElement>('.canvas-map-key-item')!;
    const other = document.createElement('button');
    const obstruction = document.createElement('section');
    obstruction.className = className;
    root.append(obstruction, other);
    let height = 120;
    vi.spyOn(obstruction, 'getBoundingClientRect').mockImplementation(() => rect(10, 62, 384, height));
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(10, 750, 40, 40));
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(rect(10, 250, 352, 490));
    // Production checks synchronously when either panel mounts or opens.
    controller.checkOverlap();
    expect(observe).toHaveBeenCalledWith(obstruction, { box: 'border-box' });
    trigger.click();
    row.focus();
    height = 400;
    resize();
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
    height = 120;
    resize();
    expect(panel.hidden).toBe(true);
    trigger.click();
    other.focus();
    height = 400;
    resize();
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(other);
    controller.dispose();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the key open but gates focus, hover and tap hints while suspended', () => {
    const trigger = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
    trigger.click();
    const row = panel.querySelector<HTMLElement>('.canvas-map-key-item')!;
    row.focus();
    expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('first');
    controller.setSuspended(true);
    expect(panel.hidden).toBe(false);
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    trigger.focus();
    row.focus();
    row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    const tap = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(tap, 'pointerType', { value: 'touch' });
    row.dispatchEvent(tap);
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    controller.setSuspended(false);
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    trigger.focus();
    row.focus();
    expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('first');
    controller.dispose();
  });

  it('releases its warning and restores its original slot on disposal', () => {
    controller.dispose();
    root.innerHTML = '<header><p data-session-save-warning>Unsaved</p><button>Discovery</button></header>';
    const warning = root.querySelector('[data-session-save-warning]')!;
    controller = mountMapKey(root, panel, () => undefined);
    expect(warning.parentElement?.className).toBe('canvas-bottom-left-warnings');
    controller.dispose();
    expect(warning.parentElement?.tagName).toBe('HEADER');
    expect(warning.nextElementSibling?.tagName).toBe('BUTTON');
  });
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

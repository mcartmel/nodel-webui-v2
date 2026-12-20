import { beforeEach, describe, expect, it } from 'vitest';
import { bindCanvasHints, glyph, iconButton, type CanvasIcon } from '../src/experiments/konva-canvas/canvas-controls';

const iconNames: CanvasIcon[] = [
  'pan', 'select', 'undo', 'minus', 'plus', 'fit', 'view', 'arrange', 'more', 'info', 'close',
  'previous', 'next', 'back', 'filter', 'size', 'locate', 'follow', 'action', 'event', 'export',
  'import', 'clear', 'check', 'arrow-left', 'arrow-right'
];

function pointer(type: string, pointerType: string, relatedTarget?: EventTarget | null): Event {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    pointerType: { value: pointerType },
    relatedTarget: { value: relatedTarget ?? null }
  });
  return event;
}

describe('canvas control icons', () => {
  beforeEach(() => { document.body.replaceChildren(); });

  it('renders decorative currentColor SVG glyphs for every supported name', () => {
    for (const name of iconNames) {
      const svg = glyph(name);
      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('focusable')).toBe('false');
      expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
      expect(svg.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    }
  });

  it('replaces button contents and always provides an accessible name', () => {
    const button = document.createElement('button');
    button.textContent = 'old contents';
    iconButton(button, 'undo', 'Undo move', 'Undo the last move');
    expect(button.childElementCount).toBe(1);
    expect(button.getAttribute('aria-label')).toBe('Undo move');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.dataset.hint).toBe('Undo the last move');
    iconButton(button, 'info', 'Canvas information');
    expect(button.dataset.hint).toBeUndefined();
    expect(button.getAttribute('aria-label')).toBe('Canvas information');
    iconButton(button, 'plus', '  ');
    expect(button.getAttribute('aria-label')).toBe('Zoom in');
  });
});

describe('delegated canvas hints', () => {
  let root: HTMLElement;
  let button: HTMLButtonElement;
  let dispose: () => void;

  beforeEach(() => {
    document.body.replaceChildren();
    root = document.createElement('div');
    button = document.createElement('button');
    button.dataset.hint = 'Zoom in';
    root.append(button);
    document.body.append(root);
    dispose = bindCanvasHints(root);
  });

  it('shows a root-contained tooltip for hover and restores descriptions on exit', () => {
    button.setAttribute('aria-describedby', 'existing-description');
    button.dispatchEvent(pointer('pointerover', 'mouse'));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip?.textContent).toBe('Zoom in');
    expect(button.getAttribute('aria-describedby')).toBe(`existing-description ${tooltip?.id}`);
    button.dispatchEvent(pointer('pointerout', 'mouse', document.body));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBe('existing-description');
  });

  it('resolves delegated hover and focus from a nested SVG path to its button', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.append(path);
    button.append(svg);
    path.dispatchEvent(pointer('pointerover', 'mouse'));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip?.textContent).toBe('Zoom in');
    expect(button.getAttribute('aria-describedby')).toBe(tooltip?.id);
    path.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
  });

  it('shows on focus, closes on Escape, and does not reopen until focus leaves', () => {
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).not.toBeNull();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).not.toBeNull();
  });

  it('ignores touch hover and removes listeners and tooltip on cleanup', () => {
    button.dispatchEvent(pointer('pointerover', 'touch'));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    button.dispatchEvent(pointer('pointerdown', 'touch'));
    expect(root.querySelector('[role="tooltip"]')).not.toBeNull();
    button.dispatchEvent(pointer('pointerout', 'touch', document.body));
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).not.toBeNull();
    dispose();
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    expect(button.hasAttribute('aria-describedby')).toBe(false);
    button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('clamps the tooltip to the visible viewport', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 200 });
    button.getBoundingClientRect = () => ({ left: 300, right: 320, top: 0, bottom: 20, width: 20, height: 20, x: 300, y: 0, toJSON: () => ({}) });
    button.dispatchEvent(pointer('pointerover', 'mouse'));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(parseFloat(tooltip.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(tooltip.style.left) + 48).toBeLessThanOrEqual(312);
    expect(parseFloat(tooltip.style.top)).toBeGreaterThanOrEqual(8);
  });
});

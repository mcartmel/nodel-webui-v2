import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bindCanvasHints, glyph, iconButton, type CanvasIcon } from '../src/experiments/konva-canvas/canvas-controls';

const iconNames: CanvasIcon[] = [
  'pan', 'select', 'undo', 'minus', 'plus', 'fit', 'view', 'arrange', 'more', 'info', 'close',
  'previous', 'next', 'back', 'filter', 'size', 'locate', 'follow', 'action', 'event', 'export',
  'import', 'clear', 'check', 'arrow-left', 'arrow-right', 'network', 'warning', 'binding-fault'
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
  afterEach(() => dispose());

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

  it('refreshes the focused tooltip and describedby when its hint changes', () => {
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const previous = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(previous.textContent).toBe('Zoom in');
    button.dataset.hint = 'HTTP advertisements only. Health checks disabled.';
    root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: button }));
    const updated = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(updated).not.toBe(previous);
    expect(updated.textContent).toContain('Health checks disabled');
    expect(button.getAttribute('aria-describedby')).toBe(updated.id);
  });

  it('renders discovery hints as safe structured summaries and updates the focused summary', () => {
    button.dataset.hintFormat = 'discovery';
    button.dataset.hintNodes = '12 nodes';
    button.dataset.hintIssues = '2 warnings';
    button.dataset.hintFaults = '1 faulty binding';
    button.dataset.hintScope = 'HTTP advertisements';
    button.dataset.hintInventory = 'complete';
    button.dataset.hintInventoryAge = 'just now';
    button.dataset.hintPassAge = '1 min ago';
    button.dataset.hintWarnings = '<img src=x onerror=alert(1)>';
    button.dataset.hint = '12 nodes. HTTP advertisements only. HTTP inventory complete. Full context.';
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip.querySelector('.canvas-control-tooltip-count')?.textContent).toBe('12 nodes');
    expect(tooltip.textContent).toContain('HTTP advertisements');
    expect([...tooltip.querySelectorAll('.canvas-control-tooltip-row')].map(row => row.textContent)).toEqual([
      'HTTP inventorycomplete', 'Last inventoryjust now', 'Last pass1 min ago'
    ]);
    expect(tooltip.querySelector('.canvas-control-tooltip-warnings')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(tooltip.querySelector('img')).toBeNull();
    expect(tooltip.querySelector('.canvas-control-tooltip-context')?.textContent).toContain('HTTP advertisements only');
    const summary = tooltip.querySelector('.canvas-control-tooltip-summary');
    root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: button }));
    expect(tooltip.querySelector('.canvas-control-tooltip-summary')).toBe(summary);
    button.dataset.hintWarnings = 'Coverage incomplete';
    root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: button }));
    expect(tooltip.querySelector('.canvas-control-tooltip-warnings')?.textContent).toBe('Coverage incomplete');
    button.dataset.hintNodes = '13 nodes';
    button.dataset.hint = '13 nodes. HTTP advertisements only. HTTP inventory complete. Full context.';
    root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: button }));
    expect(root.querySelector('[role="tooltip"]')).toBe(tooltip);
    expect(tooltip.querySelector('.canvas-control-tooltip-count')?.textContent).toBe('13 nodes');
    expect(tooltip.querySelector('.canvas-control-tooltip-context')?.textContent).toBe(button.dataset.hint);
    expect(button.getAttribute('aria-describedby')).toBe(tooltip.id);
  });

  it('retains the same Discovery tooltip in both directions and dismisses on exit or Escape', () => {
    button.dataset.hintFormat = 'discovery';
    button.dataset.hintNodes = '2 nodes';
    button.dataset.hint = '2 nodes. HTTP advertisements only.';
    button.setAttribute('aria-describedby', 'existing-description');
    button.dispatchEvent(pointer('pointerover', 'mouse'));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    button.dispatchEvent(pointer('pointerout', 'mouse', tooltip));
    tooltip.dispatchEvent(pointer('pointerover', 'mouse', button));
    tooltip.dispatchEvent(pointer('pointerout', 'mouse', button));
    button.dispatchEvent(pointer('pointerover', 'mouse', tooltip));
    expect(root.querySelector('[role="tooltip"]')).toBe(tooltip);
    expect(button.getAttribute('aria-describedby')).toBe(`existing-description ${tooltip.id}`);
    button.dispatchEvent(pointer('pointerout', 'mouse', tooltip));
    tooltip.dispatchEvent(pointer('pointerout', 'mouse', document.body));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBe('existing-description');

    button.dispatchEvent(pointer('pointerover', 'mouse'));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[role="tooltip"]')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBe('existing-description');
    button.dispatchEvent(pointer('pointerover', 'mouse', document.body));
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

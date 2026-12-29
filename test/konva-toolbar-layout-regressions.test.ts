// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindCanvasToolbar } from '../src/experiments/konva-canvas/canvas-toolbar';
import { bindLayoutBackup } from '../src/experiments/konva-canvas/layout-backup-binding';
import type { PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';

describe('canvas toolbar and portable layout regressions', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps compact tools in the same order on direct and stepped resize without moving unrelated focus', () => {
    document.body.innerHTML = `<div id="canvas">
      <div class="selection-controls"><button id="pan">Pan</button><button data-area-tool>Draw area</button><button data-canvas-undo disabled>Undo</button></div>
      <div class="selection-controls" data-zoom-tools><button data-view="zoom-out" disabled>Zoom out</button></div>
      <div class="selection-controls"><button data-more-tools>More</button></div>
      <section data-more-popover hidden><div data-compact-tools></div></section>
    </div>`;
    let layout: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { layout = callback; }
      observe() { /* Resize is triggered explicitly by the fixture. */ }
      disconnect() { layout = undefined; }
    });
    const root = document.querySelector<HTMLElement>('#canvas')!;
    let width = 680;
    vi.spyOn(root, 'clientWidth', 'get').mockImplementation(() => width);
    const { dispose } = bindCanvasToolbar(root);
    const area = root.querySelector<HTMLButtonElement>('[data-area-tool]')!;
    const zoom = root.querySelector<HTMLElement>('[data-zoom-tools]')!;
    const compact = root.querySelector<HTMLElement>('[data-compact-tools]')!;
    const undo = root.querySelector<HTMLButtonElement>('[data-canvas-undo]')!;
    const pan = root.querySelector<HTMLButtonElement>('#pan')!;
    const resize = (next: number) => { width = next; layout?.(); };
    pan.focus();

    resize(459);
    expect([...compact.children]).toEqual([zoom, area]);
    expect(zoom.querySelector('button')?.disabled).toBe(true);
    expect(undo.disabled).toBe(true);
    resize(460);
    expect([...compact.children]).toEqual([zoom]);
    expect(area.nextElementSibling).toBe(undo);
    resize(651);
    expect(compact.children).toHaveLength(0);
    expect(zoom.nextElementSibling?.firstElementChild).toBe(root.querySelector('[data-more-tools]'));
    resize(650);
    expect([...compact.children]).toEqual([zoom]);
    resize(459);
    expect([...compact.children]).toEqual([zoom, area]);
    expect(document.activeElement).toBe(pan);
    expect(root.querySelector<HTMLElement>('[data-more-popover]')?.hidden).toBe(true);
    dispose();
  });

  it('keeps More open through remembered-map dialog Escape and restores its trigger', async () => {
    document.body.innerHTML = `<div id="canvas"><div class="view-controls">
      <button data-more-tools>More</button><section data-more-popover hidden><button id="clear-map">Clear device map</button></section>
      <dialog data-remembered-confirmation><button id="dialog-cancel">Cancel</button></dialog>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const { dispose } = bindCanvasToolbar(root);
    const more = root.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const menu = root.querySelector<HTMLElement>('[data-more-popover]')!;
    const trigger = root.querySelector<HTMLButtonElement>('#clear-map')!;
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    more.click();
    trigger.focus();
    dialog.setAttribute('open', '');
    root.querySelector<HTMLButtonElement>('#dialog-cancel')!.focus();

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(false);
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    await Promise.resolve();

    expect(menu.hidden).toBe(false);
    expect(document.activeElement).toBe(trigger);
    dispose();
  });

  it('leaves More open and restores its button if the original dialog trigger was removed', async () => {
    document.body.innerHTML = `<div id="canvas"><div class="view-controls">
      <button data-more-tools>More</button><section data-more-popover hidden><button id="clear-map">Clear</button></section>
      <dialog data-remembered-confirmation><button>Cancel</button></dialog>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const { dispose } = bindCanvasToolbar(root);
    const more = root.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const menu = root.querySelector<HTMLElement>('[data-more-popover]')!;
    const trigger = root.querySelector<HTMLButtonElement>('#clear-map')!;
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    more.click();
    trigger.focus();
    dialog.setAttribute('open', '');
    dialog.querySelector('button')!.focus();
    trigger.remove();
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    await Promise.resolve();

    expect(menu.hidden).toBe(false);
    expect(document.activeElement).toBe(more);
    dispose();
  });

  it.each([
    { focus: 'Clear', restores: true },
    { focus: 'the closing dialog', restores: true },
    { focus: 'the body after Clear loses focus', restores: true },
    { focus: 'another More item', restores: false },
    { focus: 'the body after another More item loses focus', restores: false },
  ])('hides Clear after a successful async confirmation when focus is on $focus', async ({ focus, restores }) => {
    document.body.innerHTML = `<div id="canvas"><button data-more-tools aria-expanded="false">More</button>
      <section data-more-popover hidden><button id="clear-map">Clear device map</button><button id="export">Export</button></section>
      <dialog data-remembered-confirmation><button>Confirm</button></dialog>
    </div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const { dispose } = bindCanvasToolbar(root);
    const more = root.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const menu = root.querySelector<HTMLElement>('[data-more-popover]')!;
    const clear = root.querySelector<HTMLButtonElement>('#clear-map')!;
    const exportButton = root.querySelector<HTMLButtonElement>('#export')!;
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    const confirm = dialog.querySelector('button')!;
    let finishCommit!: () => void;
    const hideAfterCommit = new Promise<void>(resolve => { finishCommit = resolve; }).then(() => {
      // The renderer announces success just before hiding the action.
      clear.dispatchEvent(new Event('topology-device-map-cleared', { bubbles: true }));
      clear.hidden = true;
    });
    more.click();
    clear.focus();
    dialog.setAttribute('open', '');
    confirm.focus();
    dialog.removeAttribute('open');

    if (focus !== 'the closing dialog') {
      dialog.dispatchEvent(new Event('close'));
      // Move focus before the queued dialog-close restoration can run.
      if (!restores) exportButton.focus();
      await Promise.resolve();
      expect(document.activeElement).toBe(restores ? clear : exportButton);
      if (focus.startsWith('the body')) {
        (restores ? clear : exportButton).blur();
        expect(document.activeElement).toBe(document.body);
      }
    }
    const focusBeforeCommit = document.activeElement;
    expect(clear.hidden).toBe(false);
    finishCommit();
    await hideAfterCommit;

    if (focus === 'the closing dialog') {
      dialog.dispatchEvent(new Event('close'));
      await Promise.resolve();
    }
    expect(clear.hidden).toBe(true);
    expect(menu.hidden).toBe(false);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(restores ? more : focusBeforeCommit);
    dispose();
  });

  it('shows Soft directional only when checked or More styles is expanded', () => {
    document.body.innerHTML = `<div id="canvas"><fieldset>
      <label><input type="radio" name="direct-style" value="straight" data-direct-style checked> Straight</label>
      <button data-more-styles aria-expanded="false">More styles</button>
      <label id="topology-soft" hidden><input type="radio" name="direct-style" value="soft" data-direct-style> Soft directional</label>
    </fieldset></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const { dispose } = bindCanvasToolbar(root);
    const styles = root.querySelector<HTMLButtonElement>('[data-more-styles]')!;
    const soft = root.querySelector<HTMLElement>('#topology-soft')!;
    const softChoice = soft.querySelector('input')!;
    const straight = root.querySelector<HTMLInputElement>('input[value="straight"]')!;

    expect(soft.hidden).toBe(true);
    styles.click();
    expect(soft.hidden).toBe(false);
    softChoice.click();
    styles.click();
    expect(styles.getAttribute('aria-expanded')).toBe('false');
    expect(softChoice.checked).toBe(true);
    expect(soft.hidden).toBe(false);
    straight.click();
    expect(straight.checked).toBe(true);
    expect(softChoice.checked).toBe(false);
    expect(soft.hidden).toBe(true);
    expect(styles.getAttribute('aria-expanded')).toBe('false');
    styles.click();
    softChoice.click();
    straight.click();
    expect(soft.hidden).toBe(false);
    dispose();
  });

  it('keeps Pan/Select help outside More and opens the keyboard reference as an accessible focused dialog', () => {
    document.body.innerHTML = `<div id="canvas"><div class="view-controls">
      <button data-canvas-tool="pan" aria-label="Pan tool">Pan</button>
      <button data-canvas-tool="select" aria-label="Select tool">Select</button>
      <button data-more-tools aria-controls="menu" aria-expanded="false">More</button>
      <section id="menu" data-more-popover hidden><button data-keyboard-shortcuts>Keyboard shortcuts</button></section>
      <p data-selection-hint>Pan help</p>
      <dialog data-keyboard-shortcuts-dialog><button data-shortcuts-close>Close</button></dialog>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const dialog = root.querySelector<HTMLDialogElement>('[data-keyboard-shortcuts-dialog]')!;
    const showModal = vi.fn(() => dialog.setAttribute('open', ''));
    dialog.showModal = showModal;
    const { dispose } = bindCanvasToolbar(root);
    const more = root.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const menu = root.querySelector<HTMLElement>('[data-more-popover]')!;
    const action = root.querySelector<HTMLButtonElement>('[data-keyboard-shortcuts]')!;
    const hint = root.querySelector<HTMLElement>('[data-selection-hint]')!;

    expect(more.textContent).toBe('More');
    expect(more.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('[data-canvas-tool="pan"]')?.getAttribute('data-hint')).toContain('drag the map');
    expect(root.querySelector('[data-canvas-tool="select"]')?.getAttribute('data-hint')).toContain('Shift to add');
    expect(hint.closest('[data-more-popover]')).toBeNull();
    more.click();
    action.click();

    expect(menu.hidden).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(showModal).toHaveBeenCalledOnce();
    expect(root.querySelector('[data-shortcuts-close]')).toBe(document.activeElement);
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    expect(more).toBe(document.activeElement);
    dispose();
  });

  it('keeps hosted toolbar dialog focus and disposal isolated to its canvas root', () => {
    document.body.innerHTML = ['left', 'right'].map(id => `<div id="${id}">
      <button data-more-tools>More</button><section data-more-popover hidden><button data-keyboard-shortcuts>Keyboard shortcuts</button></section>
      <dialog data-keyboard-shortcuts-dialog><button data-shortcuts-close>Close</button></dialog>
    </div>`).join('');
    const left = document.querySelector<HTMLElement>('#left')!;
    const right = document.querySelector<HTMLElement>('#right')!;
    for (const root of [left, right]) {
      const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
      dialog.showModal = vi.fn(() => dialog.setAttribute('open', ''));
    }
    const { dispose: disposeLeft } = bindCanvasToolbar(left);
    const { dispose: disposeRight } = bindCanvasToolbar(right);
    const leftMore = left.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const rightMore = right.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    leftMore.click();
    left.querySelector<HTMLButtonElement>('[data-keyboard-shortcuts]')!.click();
    const leftDialog = left.querySelector<HTMLDialogElement>('dialog')!;
    leftDialog.removeAttribute('open');
    leftDialog.dispatchEvent(new Event('close'));

    expect(document.activeElement).toBe(leftMore);
    expect(right.querySelector<HTMLElement>('[data-more-popover]')!.hidden).toBe(true);
    disposeLeft();
    rightMore.click();
    expect(right.querySelector<HTMLElement>('[data-more-popover]')!.hidden).toBe(false);
    disposeRight();
  });

  it('closes a keyboard dialog on disposal without restoring focus into the retired root', () => {
    document.body.innerHTML = `<div id="canvas"><button data-more-tools>More</button>
      <section data-more-popover hidden><button data-keyboard-shortcuts>Keyboard shortcuts</button></section>
      <dialog data-keyboard-shortcuts-dialog><button data-shortcuts-close>Close</button></dialog>
    </div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    dialog.showModal = vi.fn(() => dialog.setAttribute('open', ''));
    const close = vi.fn(() => dialog.removeAttribute('open'));
    dialog.close = close;
    const { dispose } = bindCanvasToolbar(root);
    root.querySelector<HTMLButtonElement>('[data-more-tools]')!.click();
    root.querySelector<HTMLButtonElement>('[data-keyboard-shortcuts]')!.click();
    root.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!.focus();

    dispose();
    dialog.dispatchEvent(new Event('close'));
    expect(close).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    expect(root.contains(document.activeElement)).toBe(false);
  });

  it('decorates the dynamically inserted Clear action and keeps the action label', async () => {
    document.body.innerHTML = `<div id="canvas"><button data-more-tools>More</button>
      <section data-more-popover hidden><button data-area-list>Areas…</button><button data-topology-show-all>Show all discovered</button>
        <button data-keyboard-shortcuts>Keyboard shortcuts</button><section data-device-map><div data-clear-slot></div></section>
      </section></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const { dispose } = bindCanvasToolbar(root);
    const clear = document.createElement('button');
    clear.dataset.topologyClear = '';
    clear.textContent = 'Clear device map';
    root.querySelector('[data-clear-slot]')!.append(clear);
    await Promise.resolve();

    expect(clear.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(clear.querySelector('.canvas-menu-label')?.textContent).toBe('Clear device map');
    for (const selector of ['[data-area-list]', '[data-topology-show-all]', '[data-keyboard-shortcuts]']) {
      const button = root.querySelector<HTMLButtonElement>(selector)!;
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(button.querySelector('.canvas-menu-label')?.textContent).not.toBe('');
    }
    dispose();
  });

  it('owns a single malformed-import status inside the dialog and closes before detaching', async () => {
    document.body.innerHTML = `<main><div class="view-controls"><button data-more-tools>More</button><section data-more-popover hidden>
      <div data-layout-actions><button data-layout-files hidden>Import / export layout…</button></div>
      <div data-device-map hidden><div data-clear-slot></div></div></section></div></main>`;
    const root = document.querySelector<HTMLElement>('main')!;
    const host: PortableLayoutControlHost = {
      sourcePage: '/topology.html',
      snapshot: () => ({ revision: 1, durable: true, layout: { cards: new Map() } }),
      apply: async () => ({ status: 'committed', revision: 2 })
    };
    const { dispose: disposeToolbar } = bindCanvasToolbar(root);
    const dispose = bindLayoutBackup(host, root);
    const dialog = root.querySelector<HTMLDialogElement>('dialog[data-topology-layout-backup-root]')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = vi.fn(() => {
      expect(dialog.isConnected).toBe(true);
      dialog.open = false;
      dialog.dispatchEvent(new Event('close'));
    });
    const more = root.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const trigger = root.querySelector<HTMLButtonElement>('[data-layout-files]')!;
    more.click();
    trigger.click();
    expect(dialog.open).toBe(true);
    expect(root.querySelector('[data-more-popover]')!.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('[data-device-map]')!.hasAttribute('hidden')).toBe(true);
    expect(document.activeElement).toBe(dialog.querySelector('h2'));
    const file = dialog.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(file, 'files', { configurable: true, value: [{ size: 1, text: async () => '{' }] });
    file.dispatchEvent(new Event('change'));
    const status = document.querySelector<HTMLElement>('.portable-layout-status')!;
    await vi.waitFor(() => expect(status.textContent).toContain('Import rejected: malformed'));

    expect(status.closest('[data-more-popover]')).toBeNull();
    expect(status.closest('dialog')).toBe(dialog);
    expect(document.querySelectorAll('[role=status]')).toHaveLength(1);
    dispose();
    expect(dialog.close).toHaveBeenCalledTimes(1);
    expect(dialog.isConnected).toBe(false);
    expect(trigger.hidden).toBe(true);
    expect(document.querySelector('.portable-layout-status')).toBeNull();
    disposeToolbar();
  });
});

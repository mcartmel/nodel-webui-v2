// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindCanvasToolbar } from '../src/experiments/konva-canvas/canvas-toolbar';
import { createPortableLayoutControls, type PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';

describe('canvas toolbar and portable layout regressions', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps More open through remembered-map dialog Escape and restores its trigger', async () => {
    document.body.innerHTML = `<div id="canvas"><div class="view-controls">
      <button data-more-tools>More</button><section data-more-popover hidden><button id="clear-map">Clear device map</button></section>
      <dialog data-remembered-confirmation><button id="dialog-cancel">Cancel</button></dialog>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const dispose = bindCanvasToolbar(root);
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
    const dispose = bindCanvasToolbar(root);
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
    const dispose = bindCanvasToolbar(root);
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
    const dispose = bindCanvasToolbar(root);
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

  it('keeps a single actionable malformed-import status outside the More panel', async () => {
    document.body.innerHTML = `<div class="view-controls"><button data-more-tools>More</button><section data-more-popover hidden>
      <div id="backup"></div></section></div>`;
    const root = document.querySelector<HTMLElement>('#backup')!;
    const host: PortableLayoutControlHost = {
      sourcePage: '/topology.html',
      snapshot: () => ({ revision: 1, durable: true, layout: { cards: new Map() } }),
      apply: async () => ({ status: 'committed', revision: 2 })
    };
    const controls = createPortableLayoutControls(root, host);
    const file = root.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(file, 'files', { configurable: true, value: [{ size: 1, text: async () => '{' }] });
    file.dispatchEvent(new Event('change'));
    const status = document.querySelector<HTMLElement>('.portable-layout-status')!;
    await vi.waitFor(() => expect(status.textContent).toContain('Import rejected: malformed'));

    expect(status.closest('[data-more-popover]')).toBeNull();
    expect(document.querySelectorAll('[role=status]')).toHaveLength(1);
    expect(status.hidden).toBe(false);
    const retry = document.createElement('button');
    retry.textContent = 'Retry saving device map';
    const clearSlot = document.createElement('div');
    clearSlot.dataset.clearSlot = '';
    clearSlot.append(retry);
    document.querySelector('.view-controls')!.append(clearSlot);
    retry.click();
    expect(status.textContent).toBe('');
    controls.dispose();
    expect(document.querySelector('.portable-layout-status')).toBeNull();
  });
});

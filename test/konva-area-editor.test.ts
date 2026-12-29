import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAreaEditor, readAreaPalette } from '../src/experiments/konva-canvas/area-editor';
import { AREA_COLOURS, type LayoutArea } from '../src/experiments/konva-canvas/layout-area';

const area: LayoutArea = Object.freeze({ id: 'zone-a', label: 'Assembly', colour: 'slate', x: 40, y: -20, width: 180, height: 96 });

function fixture() {
  const root = document.createElement('main');
  document.body.append(root);
  const actions = {
    save: vi.fn(), remove: vi.fn(), cancel: vi.fn(), edit: vi.fn(), locate: vi.fn(), create: vi.fn()
  };
  const editor = createAreaEditor(root, actions);
  return { root, actions, editor };
}

function button(editor: ReturnType<typeof createAreaEditor>, name: string): HTMLButtonElement {
  const target = [...editor.element.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === name || item.textContent?.trim() === name);
  if (!target) throw new Error(`Missing button: ${name}`);
  return target;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('isolated area editor', () => {
  it('exports a DOM-owned component, starts hidden, lists deterministically, and routes list actions', () => {
    const { root, actions, editor } = fixture();
    expect(editor.element.parentElement).toBe(root);
    expect(editor.element.getAttribute('role')).toBe('dialog');
    expect(editor.visible).toBe(false);
    const second = { ...area, id: 'zone-b', label: '<img src=x onerror=alert(1)>', colour: 'rose' as const };
    editor.list(new Map([[second.id, second], [area.id, area]]));
    expect(editor.visible).toBe(true);
    expect([...editor.element.querySelectorAll('.canvas-area-row-name')].map(row => row.textContent)).toEqual([area.label, second.label]);
    expect(editor.element.querySelector('img')).toBeNull();
    button(editor, 'Create area').click();
    button(editor, 'Locate area Assembly').click();
    button(editor, 'Edit area Assembly').click();
    expect(actions.create).toHaveBeenCalledOnce();
    expect(actions.locate).toHaveBeenCalledWith(area.id);
    expect(actions.edit).toHaveBeenCalledWith(area.id);
    editor.close();
    expect(editor.visible).toBe(false);
    expect(actions.cancel).not.toHaveBeenCalled();
  });

  it('routes both user dismissal paths through cancel even without a draft', () => {
    const { actions, editor } = fixture();
    editor.list(new Map([[area.id, area]]));
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    button(editor, 'Create area').dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(actions.cancel).toHaveBeenCalledOnce();
    expect(editor.visible).toBe(false);
    editor.list(new Map());
    button(editor, 'Close area editor').click();
    expect(actions.cancel).toHaveBeenCalledTimes(2);
    expect(editor.visible).toBe(false);
  });

  it('keeps an isolated draft until valid submit and does not expose deletion for new areas', () => {
    const { actions, editor } = fixture();
    editor.open(area, true);
    expect(editor.visible).toBe(true);
    expect(button(editor, 'Delete area').hidden).toBe(true);
    const label = editor.element.querySelector<HTMLInputElement>('input[name="label"]')!;
    const x = editor.element.querySelector<HTMLInputElement>('input[name="x"]')!;
    const width = editor.element.querySelector<HTMLInputElement>('input[name="width"]')!;
    label.value = 'New zone';
    x.value = '-12.5';
    width.value = '220';
    editor.element.querySelector<HTMLButtonElement>('.canvas-area-swatch[data-colour="teal"]')!.click();
    expect(area).toEqual({ id: 'zone-a', label: 'Assembly', colour: 'slate', x: 40, y: -20, width: 180, height: 96 });
    editor.element.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(actions.save).toHaveBeenCalledOnce();
    expect(actions.save).toHaveBeenCalledWith({ ...area, label: 'New zone', colour: 'teal', x: -12.5, width: 220 });
    expect(editor.visible).toBe(false);
  });

  it('rejects invalid numeric drafts, allows cancel and handles Escape accessibly', () => {
    const { actions, editor } = fixture();
    editor.open(area, false);
    const width = editor.element.querySelector<HTMLInputElement>('input[name="width"]')!;
    width.value = '12';
    editor.element.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(actions.save).not.toHaveBeenCalled();
    expect(editor.element.querySelector('[role="status"]')?.textContent).toContain('valid');
    editor.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(actions.cancel).toHaveBeenCalledOnce();
    expect(editor.visible).toBe(false);
    editor.open(area, false);
    button(editor, 'Cancel').click();
    expect(actions.cancel).toHaveBeenCalledTimes(2);
  });

  it('requires confirmation before removing an existing annotation', () => {
    const { actions, editor } = fixture();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    editor.open(area, false);
    const remove = button(editor, 'Delete area');
    expect(remove.hidden).toBe(false);
    remove.click();
    expect(confirm).toHaveBeenCalledWith('Delete area “Assembly”? This only removes the area annotation.');
    expect(actions.remove).not.toHaveBeenCalled();
    expect(editor.visible).toBe(true);
    confirm.mockReturnValue(true);
    remove.click();
    expect(actions.remove).toHaveBeenCalledWith(area);
    expect(editor.visible).toBe(false);
  });

  it('defines a stable theme-aware palette and removes its DOM on dispose', () => {
    const { root, actions, editor } = fixture();
    expect(Object.keys(readAreaPalette(editor.element))).toEqual([...AREA_COLOURS]);
    const css = readFileSync(resolve(process.cwd(), 'src/experiments/konva-canvas/area-editor.css'), 'utf8');
    for (const colour of AREA_COLOURS) expect(css).toContain(`--area-${colour}:`);
    expect(css).toContain('@media (forced-colors: active)');
    const create = button(editor, 'Create area');
    editor.dispose();
    expect(root.contains(editor.element)).toBe(false);
    expect(editor.visible).toBe(false);
    create.click();
    expect(actions.create).not.toHaveBeenCalled();
    editor.list(new Map([[area.id, area]]));
    expect(root.childElementCount).toBe(0);
  });
});

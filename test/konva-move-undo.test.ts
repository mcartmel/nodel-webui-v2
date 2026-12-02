// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { bindMoveUndo, isMoveUndoShortcut } from '../src/experiments/konva-canvas/move-undo';

describe('canvas movement undo presentation', () => {
  it('does not treat repeat, IME, redo or extra modifiers as Undo', () => {
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(isMoveUndoShortcut(new KeyboardEvent('keydown', { key: 'z', ...modifiers }))).toBe(true);
      for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }]) {
        expect(isMoveUndoShortcut(new KeyboardEvent('keydown', { key: 'z', ...modifiers, ...extra }))).toBe(false);
      }
    }
    expect(isMoveUndoShortcut(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, metaKey: true }))).toBe(false);
  });

  it('keeps the button usable after announcement expiry and disables while frozen', () => {
    vi.useFakeTimers();
    const button = document.createElement('button'), status = document.createElement('p');
    const undo = vi.fn(() => true);
    const ui = bindMoveUndo(button, status, undo);
    try {
      ui.render(5, true);
      button.click();
      expect(undo).not.toHaveBeenCalled();
      ui.render(5, false);
      ui.moved(5);
      expect(status.textContent).toBe('Moved 5 nodes · Undo');
      vi.advanceTimersByTime(5000);
      expect(status.textContent).toBe('');
      button.click();
      expect(undo).toHaveBeenCalledOnce();
      ui.render(0, false);
      expect(button.disabled).toBe(true);
    } finally { ui.dispose(); vi.useRealTimers(); }
  });
});

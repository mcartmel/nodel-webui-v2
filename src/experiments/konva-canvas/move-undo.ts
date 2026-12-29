export function isMoveUndoShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.repeat && !event.isComposing && event.keyCode !== 229 &&
    event.key.toLowerCase() === 'z' && event.ctrlKey !== event.metaKey && !event.shiftKey && !event.altKey;
}

type UndoKind = 'move' | 'arrange' | 'resize' | 'area';

/** Only presentation lives here. The renderer owns the one replayable scene edit. */
export function bindMoveUndo(button: HTMLButtonElement, status: HTMLElement, undo: () => boolean) {
  let timer: number | undefined;
  let previousCount = 0;
  const announce = (text: string) => {
    if (timer !== undefined) window.clearTimeout(timer);
    status.textContent = text;
    timer = window.setTimeout(() => { status.textContent = ''; timer = undefined; }, 4500);
  };
  let unavailable = true;
  const click = () => { if (!unavailable) undo(); };
  const blur = () => { if (unavailable) button.disabled = true; };
  button.addEventListener('click', click);
  button.addEventListener('blur', blur);
  return {
    announce,
    render(count: number, frozen: boolean, kind?: UndoKind) {
      unavailable = !count || frozen;
      // Native disabled blurs a focused button. Guard activation with ARIA
      // until focus leaves, then remove the unavailable control from tab order.
      button.disabled = unavailable && button.ownerDocument.activeElement !== button;
      if (unavailable) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
      const label = kind === 'arrange' ? 'Undo last arrangement' : kind === 'resize' ? 'Undo last resize' :
        kind === 'area' ? 'Undo last area edit' : 'Undo last move';
      button.setAttribute('aria-label', label);
      button.dataset.hint = `${label} · Ctrl/⌘ Z`;
      if (!count && previousCount) status.textContent = '';
      previousCount = count;
    },
    moved(count: number) { announce(`Moved ${count} ${count === 1 ? 'node' : 'nodes'} · Undo`); },
    undone(kind: UndoKind = 'move') { announce(kind === 'arrange' ? 'Arrangement undone' : kind === 'resize' ? 'Resize undone' :
      kind === 'area' ? 'Area edit undone' : 'Move undone'); },
    dispose() {
      button.removeEventListener('click', click);
      button.removeEventListener('blur', blur);
      if (timer !== undefined) window.clearTimeout(timer);
      status.textContent = '';
      button.disabled = true;
    }
  };
}

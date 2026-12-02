export function isMoveUndoShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.repeat && !event.isComposing && event.keyCode !== 229 &&
    event.key.toLowerCase() === 'z' && event.ctrlKey !== event.metaKey && !event.shiftKey && !event.altKey;
}

/** Only presentation lives here. The renderer owns the one replayable scene edit. */
export function bindMoveUndo(button: HTMLButtonElement, status: HTMLElement, undo: () => boolean) {
  let timer: number | undefined;
  const announce = (text: string) => {
    if (timer !== undefined) window.clearTimeout(timer);
    status.textContent = text;
    timer = window.setTimeout(() => { status.textContent = ''; timer = undefined; }, 4500);
  };
  const click = () => { undo(); };
  button.addEventListener('click', click);
  return {
    render(count: number, frozen: boolean) {
      button.disabled = !count || frozen;
      if (!count) status.textContent = '';
    },
    moved(count: number) { announce(`Moved ${count} ${count === 1 ? 'node' : 'nodes'} · Undo`); },
    undone() { announce('Move undone'); },
    dispose() {
      button.removeEventListener('click', click);
      if (timer !== undefined) window.clearTimeout(timer);
      status.textContent = '';
      button.disabled = true;
    }
  };
}

import { bindCanvasHints, iconButton, type CanvasIcon } from './canvas-controls';

/** DOM ownership is local to a single canvas, including the responsive menu. */
export function bindCanvasToolbar(root: HTMLElement): () => void {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const clearHints = bindCanvasHints(root);
  const menu = root.querySelector<HTMLElement>('[data-more-popover]');
  const more = root.querySelector<HTMLButtonElement>('[data-more-tools]');
  const toggle = (selector: string, icon: CanvasIcon, hint: string) => {
    const button = root.querySelector<HTMLButtonElement>(selector);
    if (!button) return;
    const label = button.getAttribute('aria-label') ?? button.textContent ?? hint;
    iconButton(button, icon, label, hint);
    button.classList.add('nodel-button', 'nodel-button-ghost');
  };
  toggle('[data-canvas-tool="pan"]', 'pan', 'Pan · drag the map or move a card');
  toggle('[data-canvas-tool="select"]', 'select', 'Select · drag a box, Shift to add');
  toggle('[data-remove-saved-selection]', 'clear', 'Remove selected saved cards from this browser only');
  const removal = root.querySelector<HTMLButtonElement>('[data-remove-saved-selection]');
  if (removal) {
    const label = removal.ownerDocument.createElement('span');
    label.className = 'canvas-tool-label';
    removal.append(label);
  }
  toggle('[data-canvas-undo]', 'undo', 'Undo · Ctrl/⌘ Z');
  toggle('[data-area-tool]', 'area', 'Draw area · drag on empty canvas');
  toggle('[data-view="zoom-in"]', 'plus', 'Zoom in');
  toggle('[data-view="zoom-out"]', 'minus', 'Zoom out');
  toggle('[data-view="reset"]', 'fit', 'Fit map to view');
  toggle('[data-view-preferences]', 'view', 'View · wires, labels and style');
  toggle('[data-topology-arrange]', 'arrange', 'Preview an arrangement by connections');
  toggle('[data-more-tools]', 'more', 'More · saved map and help');

  const styles = root.querySelector<HTMLButtonElement>('[data-more-styles]');
  const soft = root.querySelector<HTMLElement>('#topology-soft');
  const softChoice = soft?.querySelector<HTMLInputElement>('input[data-direct-style]');
  if (styles && soft && softChoice) {
    const syncVisibility = () => { soft.hidden = styles.getAttribute('aria-expanded') !== 'true' && !softChoice.checked; };
    styles.addEventListener('click', () => {
      const open = styles.getAttribute('aria-expanded') !== 'true';
      styles.setAttribute('aria-expanded', String(open));
      syncVisibility();
    }, { signal });
    root.addEventListener('change', event => {
      if (event.target instanceof HTMLInputElement && event.target.matches('[data-direct-style]')) syncVisibility();
    }, { signal });
    syncVisibility();
  }
  const zoom = root.querySelector<HTMLElement>('[data-zoom-tools]');
  const area = root.querySelector<HTMLButtonElement>('[data-area-tool]');
  const undo = root.querySelector<HTMLButtonElement>('[data-canvas-undo]');
  const compact = root.querySelector<HTMLElement>('[data-compact-tools]');
  const anchor = more?.closest('.selection-controls');
  let lastMenuFocus: HTMLElement | undefined;
  let rememberedDialogFocus: HTMLElement | undefined;
  let rememberedDialogFocusActive = false;
  const rememberedDialog = () => root.querySelector<HTMLDialogElement>('dialog[data-remembered-confirmation]');
  const close = (restore = false) => {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    more?.setAttribute('aria-expanded', 'false');
    if (restore) more?.focus({ preventScroll: true });
  };
  const layout = () => {
    const narrow = root.clientWidth <= 650;
    if (area && compact && undo) {
      const collapse = root.clientWidth < 460;
      if (collapse !== compact.contains(area)) {
        if (collapse) compact.append(area);
        else undo.before(area);
      }
    }
    if (zoom && compact && anchor && narrow !== compact.contains(zoom)) {
      if (narrow) compact.append(zoom);
      else anchor.before(zoom);
    }
    if (more && menu && !menu.hidden) {
      const bounds = more.getBoundingClientRect();
      menu.style.top = `${Math.max(8, Math.min(bounds.bottom + 6, innerHeight - menu.offsetHeight - 8))}px`;
      menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    }
  };
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(layout);
  resize?.observe(root);
  if (menu && more) {
    const doc = root.ownerDocument;
    let lastFocus = doc.activeElement;
    // A closing dialog can leave focus on the body. Remember where it came
    // from, including unrelated focus outside this canvas during the save.
    doc.addEventListener('focusin', event => {
      if (event.target instanceof Element && event.target !== doc.body) lastFocus = event.target;
    }, { signal, capture: true });
    const ownsFocus = (trigger: HTMLElement | undefined, dialog: HTMLDialogElement | null) => {
      const active = doc.activeElement;
      const focused = !active || active === doc.body ? lastFocus : active;
      return focused && (trigger?.contains(focused) || dialog?.contains(focused));
    };
    resize?.observe(menu);
    more.addEventListener('click', () => {
      if (!menu.hidden) return close();
      lastMenuFocus = undefined;
      menu.hidden = false;
      more.setAttribute('aria-expanded', 'true');
      layout();
    }, { signal });
    root.addEventListener('keydown', event => {
      if (!menu.hidden && event.key === 'Escape' && !rememberedDialog()?.open) {
        event.preventDefault(); event.stopPropagation(); close(true);
      }
    }, { signal, capture: true });
    const outside = (event: Event) => {
      if (rememberedDialog()?.open || rememberedDialogFocusActive) return;
      if (event.target instanceof Node && !menu.contains(event.target) && !more.contains(event.target)) close();
    };
    root.addEventListener('pointerdown', outside, { signal, capture: true });
    root.addEventListener('focusin', event => {
      const target = event.target;
      if (target instanceof HTMLElement && menu.contains(target)) lastMenuFocus = target;
      if (rememberedDialog()?.open) {
        if (target instanceof HTMLElement && rememberedDialog()?.contains(target)) {
          rememberedDialogFocusActive = true;
          rememberedDialogFocus ??= lastMenuFocus;
        }
        return;
      }
      if (rememberedDialogFocusActive) return;
      outside(event);
    }, { signal });
    root.addEventListener('focusout', event => {
      if (rememberedDialog()?.open || rememberedDialogFocusActive) return;
      if (event.relatedTarget instanceof Node && !root.contains(event.relatedTarget)) close();
    }, { signal });
    menu.addEventListener('topology-device-map-cleared', event => {
      if (!menu.hidden && event.target instanceof HTMLButtonElement && ownsFocus(event.target, rememberedDialog())) {
        more.focus({ preventScroll: true });
      }
    }, { signal });
    root.addEventListener('close', event => {
      const dialog = rememberedDialog();
      if (!dialog || event.target !== dialog) return;
      const restore = rememberedDialogFocus;
      rememberedDialogFocus = undefined;
      rememberedDialogFocusActive = false;
      queueMicrotask(() => {
        if (signal.aborted || menu.hidden || dialog.open || !ownsFocus(restore, dialog)) return;
        const target = restore?.isConnected && !restore.closest('[hidden]') ? restore : more;
        target.focus({ preventScroll: true });
      });
    }, { signal, capture: true });
  }
  layout();
  area?.addEventListener('click', () => close(), { signal });
  return () => { lifetime.abort(); resize?.disconnect(); close(); clearHints(); };
}

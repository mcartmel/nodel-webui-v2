import { bindCanvasHints, iconButton, type CanvasIcon } from './canvas-controls';

interface CanvasToolbarBinding {
  suspend(): void;
  dispose(): void;
}

/** DOM ownership is local to a single canvas, including the responsive menu. */
export function bindCanvasToolbar(root: HTMLElement): CanvasToolbarBinding {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const menu = root.querySelector<HTMLElement>('[data-more-popover]');
  const more = root.querySelector<HTMLButtonElement>('[data-more-tools]');
  const clearHints = bindCanvasHints(root, { ignore: '.canvas-map-key-panel', enabled: () => !menu || menu.hidden });
  const toggle = (selector: string, icon: CanvasIcon, hint: string) => {
    const button = root.querySelector<HTMLButtonElement>(selector);
    if (!button) return;
    const label = button.getAttribute('aria-label') ?? button.textContent ?? hint;
    iconButton(button, icon, label, hint);
    button.classList.add('nodel-button', 'nodel-button-ghost');
  };
  toggle('[data-canvas-tool="pan"]', 'pan', 'Pan · drag the map or move a card');
  toggle('[data-canvas-tool="select"]', 'select', 'Select · drag a box, Shift to add');
  toggle('[data-canvas-undo]', 'undo', 'Undo · Ctrl/⌘ Z');
  toggle('[data-remove-saved-selection]', 'clear', 'Remove selected saved cards from this browser only');
  const removeSelection = root.querySelector<HTMLButtonElement>('[data-remove-saved-selection]');
  if (removeSelection && !removeSelection.querySelector('.canvas-tool-label')) {
    const label = document.createElement('span');
    label.className = 'canvas-tool-label';
    label.textContent = 'Remove';
    removeSelection.append(label);
  }
  toggle('[data-area-tool]', 'area', 'Draw area · drag on empty canvas');
  toggle('[data-view="zoom-in"]', 'plus', 'Zoom in');
  toggle('[data-view="zoom-out"]', 'minus', 'Zoom out');
  toggle('[data-view="reset"]', 'fit', 'Fit map to view');
  toggle('[data-view-preferences]', 'view', 'View · wires, labels and style');
  toggle('[data-topology-arrange]', 'arrange', 'Preview an arrangement by connections');
  const moreLabel = 'More';
  toggle('[data-more-tools]', 'more', 'More actions: areas, discovered nodes, layout files and help');
  if (more) {
    const label = document.createElement('span');
    label.textContent = 'More';
    label.className = 'canvas-tool-label';
    more.append(label);
    more.classList.add('canvas-more-trigger');
    more.setAttribute('aria-label', moreLabel);
  }
  const decorateAction = (button: HTMLButtonElement, icon: CanvasIcon) => {
    if (button.dataset.canvasActionDecorated === 'true') return;
    const labelText = button.textContent?.trim();
    if (!labelText) return;
    iconButton(button, icon, labelText);
    const label = document.createElement('span');
    label.className = 'canvas-menu-label';
    label.textContent = labelText;
    button.append(label);
    button.dataset.canvasActionDecorated = 'true';
  };
  const decorateMenuActions = () => {
    const actions: readonly [string, CanvasIcon][] = [
      ['[data-area-list]', 'area'],
      ['[data-topology-show-all]', 'locate'],
      ['[data-layout-files]', 'import'],
      ['[data-keyboard-shortcuts]', 'info'],
      ['[data-topology-clear]', 'clear'],
    ];
    for (const [selector, icon] of actions) {
      const button = root.querySelector<HTMLButtonElement>(selector);
      if (button) decorateAction(button, icon);
    }
  };
  decorateMenuActions();
  const actionsObserver = typeof MutationObserver === 'undefined' || !menu ? undefined : new MutationObserver(decorateMenuActions);
  if (actionsObserver && menu) actionsObserver.observe(menu, { childList: true, subtree: true });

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
  const shortcuts = root.querySelector<HTMLButtonElement>('[data-keyboard-shortcuts]');
  const shortcutsDialog = root.querySelector<HTMLDialogElement>('[data-keyboard-shortcuts-dialog]');
  const shortcutsClose = root.querySelector<HTMLButtonElement>('[data-shortcuts-close]');
  let shortcutsTrigger: HTMLElement | undefined;
  const anchor = more?.closest('.selection-controls');
  let lastMenuFocus: HTMLElement | undefined;
  let rememberedDialogFocus: HTMLElement | undefined;
  let rememberedDialogFocusActive = false;
  const rememberedDialog = () => root.querySelector<HTMLDialogElement>('dialog[data-remembered-confirmation]');
  const close = (restore = false) => {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    more?.setAttribute('aria-expanded', 'false');
    clearHints.hide();
    if (restore) more?.focus({ preventScroll: true });
  };
  const moveTool = (control: HTMLElement, move: () => void) => {
    const focused = root.ownerDocument.activeElement;
    const hadFocus = focused instanceof HTMLElement && control.contains(focused);
    move();
    // Reparenting drops focus. A tool inside closed More cannot take it back.
    if (hadFocus) {
      const target = menu?.hidden && menu.contains(focused) ? more : focused;
      target?.focus({ preventScroll: true });
    }
  };
  const layout = () => {
    const width = root.clientWidth;
    const collapseArea = width < 460;
    if (area && compact && undo && collapseArea !== compact.contains(area)) {
      moveTool(area, () => collapseArea ? compact.append(area) : undo.before(area));
    }
    const collapseZoom = width <= 650;
    if (zoom && compact && anchor && collapseZoom !== compact.contains(zoom)) {
      moveTool(zoom, () => collapseZoom ? compact.prepend(zoom) : anchor.before(zoom));
    }
    if (more && menu && !menu.hidden) {
      const bounds = more.getBoundingClientRect();
      const view = root.ownerDocument.defaultView;
      if (!view) return;
      menu.style.maxHeight = `${Math.max(120, view.innerHeight - 16)}px`;
      menu.style.top = `${Math.max(8, Math.min(bounds.bottom + 6, view.innerHeight - menu.offsetHeight - 8))}px`;
      menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, view.innerWidth - menu.offsetWidth - 8))}px`;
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
      clearHints.hide();
      menu.hidden = false;
      more.setAttribute('aria-expanded', 'true');
      layout();
    }, { signal });
    menu.addEventListener('click', event => {
      // Close More before the layout action's own click handler shows its dialog.
      if (event.target instanceof Element && event.target.closest('button[data-layout-files]:not([hidden])')) close(true);
      // Hand off focus before these actions can hide or change the active control.
      if (event.target instanceof Element && event.target.closest('button:is([data-area-tool], [data-topology-show-all]):not([hidden], :disabled)')) close(true);
    }, { signal, capture: true });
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
  const blurCanvasFocus = () => {
    const active = root.ownerDocument.activeElement;
    if (active instanceof HTMLElement && root.contains(active)) active.blur();
  };
  const dismissShortcuts = () => {
    // Clear both the live modal's return target and any queued close event's target.
    shortcutsTrigger = undefined;
    if (!shortcutsDialog?.open) return;
    shortcutsDialog.close();
    blurCanvasFocus();
  };
  if (shortcuts && shortcutsDialog) {
    shortcuts.addEventListener('click', () => {
      if (shortcutsDialog.open) return;
      shortcutsTrigger = more ?? undefined;
      close();
      // Only the close handler restores toolbar focus; native close must not
      // remember an in-canvas target that may have become inactive.
      blurCanvasFocus();
      shortcutsDialog.showModal();
      shortcutsClose?.focus({ preventScroll: true });
    }, { signal });
    shortcutsDialog.addEventListener('close', () => {
      if (shortcutsDialog.open) return; // A queued close can outlive a suspension and reopening.
      const trigger = shortcutsTrigger;
      shortcutsTrigger = undefined;
      if (!signal.aborted && trigger?.isConnected) trigger.focus({ preventScroll: true });
    }, { signal });
  }
  layout();
  return {
    suspend: dismissShortcuts,
    dispose() {
      dismissShortcuts();
      lifetime.abort();
      actionsObserver?.disconnect();
      resize?.disconnect();
      close();
      clearHints();
    }
  };
}

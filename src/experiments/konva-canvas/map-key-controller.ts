import { bindCanvasHints, iconButton } from './canvas-controls';

export interface MapKeyController {
  refresh(): void;
  setSuspended(suspended: boolean): void;
  checkOverlap(): void;
  dispose(): void;
}

let controllerSequence = 0;

/** Mounts the real-canvas key independently of toolbar and stage lifetimes. */
export function mountMapKey(root: HTMLElement, panel: HTMLElement, refresh: () => void): MapKeyController {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const surface = root.querySelector<HTMLElement>('.experiment-shell') ?? root;
  const trigger = doc.createElement('button');
  const panelId = `canvas-map-key-panel-${++controllerSequence}`;
  trigger.className = 'nodel-button canvas-map-key-trigger';
  trigger.setAttribute('aria-controls', panelId);
  trigger.setAttribute('aria-expanded', 'false');
  iconButton(trigger, 'info', 'Map key');
  panel.id = panelId;
  panel.classList.add('canvas-map-key-panel');
  panel.hidden = true;
  const shell = doc.createElement('section');
  shell.className = 'canvas-bottom-left-stack';
  shell.setAttribute('aria-label', 'Map key');
  const warningStack = doc.createElement('div');
  warningStack.className = 'canvas-bottom-left-warnings';
  shell.append(warningStack, trigger, panel);
  surface.append(shell);

  const warning = root.querySelector<HTMLElement>('[data-session-save-warning]');
  const saved = root.querySelector<HTMLElement>('.canvas-saved-map-controls');
  const layout = root.querySelector<HTMLElement>('[data-topology-layout-status]');
  const moved = [warning, saved, layout].flatMap(item => {
    if (!item) return [];
    const slot = doc.createComment('bottom-left control');
    item.before(slot);
    warningStack.append(item);
    return [{ item, slot }];
  });
  let open = false;
  let suspended = false;
  let disposed = false;
  const hints = bindCanvasHints(shell, { describe: false, enabled: () => !suspended });
  const watchedPanels = new Set<HTMLElement>();
  const rows = () => [...panel.querySelectorAll<HTMLElement>('.canvas-map-key-item')];
  const close = (restoreFocus: boolean) => {
    if (!open) return;
    open = false;
    hints.hide();
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    for (const row of rows()) row.tabIndex = -1;
    if (restoreFocus && trigger.isConnected && !suspended) trigger.focus({ preventScroll: true });
  };
  const onTrigger = () => {
    if (suspended) return;
    if (open) { close(false); return; }
    checkOverlap();
    if (trigger.classList.contains('is-obstructed')) return;
    open = true;
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    rows().forEach((row, index) => { row.tabIndex = index === 0 ? 0 : -1; });
    refresh();
    checkOverlap();
  };
  const onKeys = (event: KeyboardEvent) => {
    if (!open || suspended || !shell.contains(event.target as Node) || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || hints.dismiss()) return;
      close(true);
      return;
    }
    const items = rows();
    const index = items.indexOf(event.target as HTMLElement);
    if (index < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((item, i) => { item.tabIndex = i === next ? 0 : -1; });
    const item = items[next]!;
    const bounds = panel.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    const zoom = panel.currentCSSZoom || 1;
    const top = bounds.top + (panel.clientTop + 3) * zoom;
    const bottom = bounds.top + (panel.clientTop + panel.clientHeight - 3) * zoom;
    if (row.top < top) panel.scrollTop += (row.top - top) / zoom;
    else if (row.bottom > bottom) panel.scrollTop += (row.bottom - bottom) / zoom;
    item.focus({ preventScroll: true });
  };
  const onPointer = (event: Event) => {
    if (open && event.target instanceof win.Node && !panel.contains(event.target)) hints.hide();
  };
  const checkOverlap = () => {
    if (disposed || suspended || !shell.isConnected) return;
    const panels = new Set(root.querySelectorAll<HTMLElement>('.canvas-binding-chooser, .discovery-panel'));
    for (const element of watchedPanels) if (!panels.has(element)) {
      observer?.unobserve(element);
      watchedPanels.delete(element);
    }
    for (const element of panels) if (!watchedPanels.has(element)) {
      observer?.observe(element, { box: 'border-box' });
      watchedPanels.add(element);
    }
    const triggerRect = trigger.getBoundingClientRect();
    const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const visible = [...panels].flatMap(element => {
      if (element.hidden) return [];
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 ? [{ element, rect }] : [];
    });
    const sheet = visible.length > 0 && win.getComputedStyle(shell).getPropertyValue('--map-key-sheet').trim() === '1';
    const obstruction = visible.find(({ rect }) => intersects(triggerRect, rect)) ?? (sheet ? visible[0] : undefined);
    const focus = doc.activeElement;
    // Keep the hidden trigger in layout so its rectangle can be rechecked on shrink/close.
    trigger.classList.toggle('is-obstructed', !!obstruction);
    if (open) {
      const keyRect = panel.getBoundingClientRect();
      // A short scrollport is usable as long as it can show a complete key row.
      const cramped = panel.clientHeight < (rows()[0]?.offsetHeight ?? 1);
      if (obstruction || cramped || visible.some(({ rect }) => keyRect.width > 0 && intersects(keyRect, rect))) {
        close(!obstruction && panel.contains(focus));
      }
    }
    if (obstruction && (focus === trigger || panel.contains(focus))) {
      // Only replace focus that would otherwise disappear; leave panel/toolbar focus alone.
      const fallback = obstruction.element.matches('.discovery-panel') ? root.querySelector<HTMLElement>('[data-discovery-toggle]')
        : obstruction.element.querySelector<HTMLElement>('#topology-binding-heading');
      fallback?.focus({ preventScroll: true });
    }
  };
  const onResize = () => checkOverlap();
  const observer = win.ResizeObserver ? new win.ResizeObserver(onResize) : undefined;
  observer?.observe(surface);
  observer?.observe(warningStack);
  const onDiscoveryToggle = () => checkOverlap();
  root.addEventListener('canvas-discovery-panel-toggle', onDiscoveryToggle);
  trigger.addEventListener('click', onTrigger);
  root.addEventListener('keydown', onKeys, true);
  doc.addEventListener('pointerdown', onPointer, true);
  for (const type of ['pointerdown', 'pointerup', 'click', 'wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    shell.addEventListener(type, event => {
      if (event.target instanceof win.Node && panel.contains(event.target)) {
        if (type === 'touchmove' || type === 'wheel' || type === 'touchcancel') hints.hide();
        event.stopPropagation();
      }
    }, { passive: true });
  }
  for (const row of rows()) row.tabIndex = -1;
  checkOverlap();

  return {
    refresh,
    setSuspended(value) {
      suspended = value;
      if (value) hints.hide();
      else checkOverlap();
    },
    checkOverlap,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      watchedPanels.clear();
      hints();
      root.removeEventListener('canvas-discovery-panel-toggle', onDiscoveryToggle);
      trigger.removeEventListener('click', onTrigger);
      root.removeEventListener('keydown', onKeys, true);
      doc.removeEventListener('pointerdown', onPointer, true);
      for (const { item, slot } of moved) slot.replaceWith(item);
      shell.remove();
    }
  };
}

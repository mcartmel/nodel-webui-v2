import { faArrowLeft } from '@fortawesome/free-solid-svg-icons/faArrowLeft';
import { faArrowPointer } from '@fortawesome/free-solid-svg-icons/faArrowPointer';
import { faBolt } from '@fortawesome/free-solid-svg-icons/faBolt';
import { faBullseye } from '@fortawesome/free-solid-svg-icons/faBullseye';
import { faCheck } from '@fortawesome/free-solid-svg-icons/faCheck';
import { faChevronLeft } from '@fortawesome/free-solid-svg-icons/faChevronLeft';
import { faChevronRight } from '@fortawesome/free-solid-svg-icons/faChevronRight';
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons/faCircleInfo';
import { faEllipsis } from '@fortawesome/free-solid-svg-icons/faEllipsis';
import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons/faArrowUpRightFromSquare';
import { faObjectGroup } from '@fortawesome/free-solid-svg-icons/faObjectGroup';
import { faExpand } from '@fortawesome/free-solid-svg-icons/faExpand';
import { faEye } from '@fortawesome/free-solid-svg-icons/faEye';
import { faFileExport } from '@fortawesome/free-solid-svg-icons/faFileExport';
import { faFileImport } from '@fortawesome/free-solid-svg-icons/faFileImport';
import { faFilter } from '@fortawesome/free-solid-svg-icons/faFilter';
import { faHand } from '@fortawesome/free-solid-svg-icons/faHand';
import { faLocationCrosshairs } from '@fortawesome/free-solid-svg-icons/faLocationCrosshairs';
import { faMinus } from '@fortawesome/free-solid-svg-icons/faMinus';
import { faPlus } from '@fortawesome/free-solid-svg-icons/faPlus';
import { faRotateLeft } from '@fortawesome/free-solid-svg-icons/faRotateLeft';
import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons/faMagnifyingGlass';
import { faTrafficLight } from '@fortawesome/free-solid-svg-icons/faTrafficLight';
import { faTrashCan } from '@fortawesome/free-solid-svg-icons/faTrashCan';
import { faUpDown } from '@fortawesome/free-solid-svg-icons/faUpDown';
import { faWandMagicSparkles } from '@fortawesome/free-solid-svg-icons/faWandMagicSparkles';
import { faXmark } from '@fortawesome/free-solid-svg-icons/faXmark';
import './canvas-controls.css';

export type CanvasIcon =
  | 'pan' | 'select' | 'undo' | 'minus' | 'plus' | 'fit' | 'view' | 'arrange' | 'more'
  | 'info' | 'close' | 'previous' | 'next' | 'back' | 'filter' | 'size' | 'locate'
  | 'follow' | 'action' | 'event' | 'export' | 'import' | 'clear' | 'check'
  | 'arrow-left' | 'arrow-right' | 'external' | 'search' | 'area';

const icons: Record<CanvasIcon, typeof faHand> = {
  pan: faHand,
  area: faObjectGroup,
  select: faArrowPointer,
  undo: faRotateLeft,
  minus: faMinus,
  plus: faPlus,
  fit: faExpand,
  view: faEye,
  arrange: faWandMagicSparkles,
  more: faEllipsis,
  info: faCircleInfo,
  close: faXmark,
  previous: faChevronLeft,
  next: faChevronRight,
  back: faArrowLeft,
  filter: faFilter,
  size: faUpDown,
  locate: faLocationCrosshairs,
  follow: faBullseye,
  action: faBolt,
  event: faTrafficLight,
  export: faFileExport,
  import: faFileImport,
  clear: faTrashCan,
  check: faCheck,
  'arrow-left': faArrowLeft,
  'arrow-right': faChevronRight,
  external: faArrowUpRightFromSquare,
  search: faMagnifyingGlass
};

const fallbackLabels: Record<CanvasIcon, string> = {
  area: 'Draw area',
  pan: 'Pan', select: 'Select', undo: 'Undo', minus: 'Zoom out', plus: 'Zoom in', fit: 'Fit view',
  view: 'View options', arrange: 'Arrange', more: 'More options', info: 'Information', close: 'Close',
  previous: 'Previous', next: 'Next', back: 'Back', filter: 'Filter', size: 'Resize', locate: 'Locate',
  follow: 'Follow', action: 'Action', event: 'Event', export: 'Export', import: 'Import', clear: 'Clear',
  check: 'Confirm', 'arrow-left': 'Arrow left', 'arrow-right': 'Arrow right', external: 'Open in new tab', search: 'Search'
};

/** Create a currentColor SVG glyph. The icon is decorative; its control owns its accessible name. */
export function glyph(name: CanvasIcon): SVGSVGElement {
  const icon = icons[name];
  const [width, height, , , rawPaths] = icon.icon;
  const paths = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('data-icon', icon.iconName);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.classList.add('canvas-control-icon');
  for (const [index, data] of paths.entries()) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('fill', 'currentColor');
    if (paths.length === 2 && index === 0) path.setAttribute('opacity', '0.4');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}

/** Configure an existing button with an icon and a reliable text-based accessible name. */
export function iconButton(button: HTMLButtonElement, name: CanvasIcon, label: string, hint?: string): void {
  button.replaceChildren(glyph(name));
  button.setAttribute('aria-label', label.trim() || fallbackLabels[name]);
  button.setAttribute('type', 'button');
  if (hint?.trim()) button.setAttribute('data-hint', hint.trim());
  else button.removeAttribute('data-hint');
}

interface ActiveHint {
  readonly target: Element;
  readonly tooltip: HTMLDivElement;
  readonly describedBy: string | null;
}

let tooltipSequence = 0;

/** Attach delegated tooltip listeners and return a disposer with an explicit dismissal handle. */
export function bindCanvasHints(root: HTMLElement, options?: { ignore?: string; describe?: boolean; enabled?: () => boolean }) {
  const doc = root.ownerDocument;
  let active: ActiveHint | undefined;
  let dismissed: Element | undefined;
  let disposed = false;

  const hintTarget = (target: EventTarget | null): Element | undefined => {
    const view = doc.defaultView;
    if (!view || !(target instanceof view.Element)) return undefined;
    const candidate = target.closest('[data-hint]');
    return candidate && root.contains(candidate) && candidate.getAttribute('data-hint')?.trim() &&
      !(options?.ignore && candidate.closest(options.ignore)) ? candidate : undefined;
  };

  const hide = () => {
    if (!active) return;
    const { target, tooltip, describedBy } = active;
    if (describedBy === null) target.removeAttribute('aria-describedby');
    else target.setAttribute('aria-describedby', describedBy);
    tooltip.remove();
    active = undefined;
  };

  const position = (target: Element, tooltip: HTMLDivElement) => {
    const win = doc.defaultView;
    if (!win) return;
    const anchor = target.getBoundingClientRect();
    const rootBounds = root.getBoundingClientRect();
    const rootHasBounds = rootBounds.width > 0 && rootBounds.height > 0;
    const minX = Math.max(8, rootHasBounds ? rootBounds.left + 8 : 8);
    const maxX = Math.min(win.innerWidth - 8, rootHasBounds ? rootBounds.right - 8 : win.innerWidth - 8);
    const minY = Math.max(8, rootHasBounds ? rootBounds.top + 8 : 8);
    const maxY = Math.min(win.innerHeight - 8, rootHasBounds ? rootBounds.bottom - 8 : win.innerHeight - 8);
    const tooltipBounds = tooltip.getBoundingClientRect();
    const width = tooltipBounds.width || Math.min(240, Math.max(48, (tooltip.textContent?.length ?? 0) * 7 + 20));
    const height = tooltipBounds.height || 32;
    const desiredLeft = anchor.left + anchor.width / 2 - width / 2;
    const left = Math.max(minX, Math.min(desiredLeft, maxX - width));
    const above = anchor.top - height - 8;
    const below = anchor.bottom + 8;
    const top = above >= minY ? above : Math.min(below, maxY - height);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(minY, Math.min(top, maxY - height))}px`;
  };

  const show = (target: Element) => {
    if (disposed || options?.enabled?.() === false || target === dismissed || active?.target === target) return;
    hide();
    const hint = target.getAttribute('data-hint')?.trim();
    if (!hint) return;
    const tooltip = doc.createElement('div');
    const id = `canvas-hint-${++tooltipSequence}`;
    tooltip.id = id;
    tooltip.className = 'canvas-control-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.textContent = hint;
    const describedBy = target.getAttribute('aria-describedby');
    if (options?.describe !== false) target.setAttribute('aria-describedby', [describedBy, id].filter(Boolean).join(' '));
    root.append(tooltip);
    active = { target, tooltip, describedBy };
    position(target, tooltip);
  };

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const target = hintTarget(event.target);
    if (target && (!event.relatedTarget || !target.contains(event.relatedTarget as Node))) show(target);
  };
  const onPointerOut = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    if (!active && dismissed && (event.target === dismissed || dismissed.contains(event.target as Node))) {
      dismissed = undefined;
      return;
    }
    if (!active || (event.relatedTarget && active.target.contains(event.relatedTarget as Node))) return;
    if (event.target === active.target || active.target.contains(event.target as Node)) {
      dismissed = undefined;
      hide();
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    const target = hintTarget(event.target);
    if (target && (!event.relatedTarget || !target.contains(event.relatedTarget as Node))) show(target);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (!active && dismissed && (event.target === dismissed || dismissed.contains(event.target as Node))) {
      dismissed = undefined;
      return;
    }
    if (!active || (event.relatedTarget && active.target.contains(event.relatedTarget as Node))) return;
    if (event.target === active.target || active.target.contains(event.target as Node)) {
      dismissed = undefined;
      hide();
    }
  };
  const dismiss = () => {
    if (!active) return false;
    dismissed = active.target;
    hide();
    return true;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !dismiss()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    const target = hintTarget(event.target);
    if (target) { dismissed = undefined; show(target); }
  };

  root.addEventListener('pointerover', onPointerOver);
  root.addEventListener('pointerout', onPointerOut);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('focusout', onFocusOut);
  root.addEventListener('keydown', onKeyDown);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    hide();
    root.removeEventListener('pointerover', onPointerOver);
    root.removeEventListener('pointerout', onPointerOut);
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('focusin', onFocusIn);
    root.removeEventListener('focusout', onFocusOut);
    root.removeEventListener('keydown', onKeyDown);
  };
  return Object.assign(dispose, { dismiss, hide: () => { dismissed = undefined; hide(); } });
}

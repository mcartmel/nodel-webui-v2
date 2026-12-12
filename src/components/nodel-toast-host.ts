import { renderFontAwesomeIcon, toastIcons, uiIcons } from '../icons/fontawesome';
import { escapeHtml } from '../utils/html';

export const NODEL_TOAST = 'nodel-toast';

export type NodelToastTone = 'success' | 'info' | 'warning' | 'danger';

export interface NodelToastDetail {
  id?: string;
  message: string;
  detail?: string;
  tone?: NodelToastTone;
  durationMs?: number;
  persistent?: boolean;
  announce?: boolean;
}

interface ToastItem {
  id: string;
  message: string;
  detail: string;
  tone: NodelToastTone;
  durationMs: number;
  persistent: boolean;
  announce: boolean;
}

interface ToastAnnouncement {
  readonly id: string;
  readonly text: string;
  readonly tone: NodelToastTone;
}

const defaultToastDurationMs = 3500;
const updateToastDurationMs = 3200;
export const MAX_NODEL_TOASTS = 20;
const closeIconMarkup = renderFontAwesomeIcon(uiIcons.xmark, 'h-4 w-4');
const toneIconMarkup: Record<NodelToastTone, string> = {
  danger: renderFontAwesomeIcon(toastIcons.danger, 'h-4 w-4'),
  info: renderFontAwesomeIcon(toastIcons.info, 'h-4 w-4'),
  success: renderFontAwesomeIcon(toastIcons.success, 'h-4 w-4'),
  warning: renderFontAwesomeIcon(toastIcons.warning, 'h-4 w-4')
};

export function normalizeToastTone(tone: NodelToastDetail['tone']): NodelToastTone {
  return tone === 'success' || tone === 'warning' || tone === 'danger' ? tone : 'info';
}

export class NodelToastHost extends HTMLElement {
  private static nextHostId = 0;
  private readonly hostId = ++NodelToastHost.nextHostId;
  private sequence = 0;
  private labelSequence = 0;
  private timers = new Map<string, number>();
  private toasts: ToastItem[] = [];
  private previousFocus = new Map<string, Element | null>();
  private toastLabels = new Map<string, string>();
  private announcementQueue: ToastAnnouncement[] = [];
  private activeAnnouncement: ToastAnnouncement | null = null;
  private announcementFrame: number | null = null;
  private pendingRemovalFocus: { removedId: string; targetId: string | null } | null = null;

  connectedCallback() {
    this.classList.add('nodel-toast-host');
    this.removeAttribute('aria-live');
    if (!this.querySelector('[data-toast-list]')) {
      this.innerHTML = '<div class="contents" data-toast-list></div><div class="sr-only" data-toast-announcer="polite" aria-live="polite" aria-atomic="true"></div><div class="sr-only" data-toast-announcer="assertive" aria-live="assertive" aria-atomic="true"></div>';
    }
    this.addEventListener('click', this.handleClick);
    this.render();
    this.toasts.forEach((toast) => this.queueAnnouncement(toast));
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.handleClick);
    for (const timer of this.timers.values()) {
      window.clearTimeout(timer);
    }
    this.timers.clear();
    if (this.announcementFrame !== null) window.cancelAnimationFrame(this.announcementFrame);
    this.announcementFrame = null;
    this.announcementQueue = [];
    this.activeAnnouncement = null;
    this.pendingRemovalFocus = null;
    this.querySelectorAll('[data-toast-announcer]').forEach((announcer) => { announcer.textContent = ''; });
    const retained = new Set(this.toasts.filter((toast) => toast.persistent).map((toast) => toast.id));
    for (const toast of this.toasts) {
      if (retained.has(toast.id)) continue;
      this.previousFocus.delete(toast.id);
      this.toastLabels.delete(toast.id);
    }
    this.toasts = this.toasts.filter((toast) => toast.persistent);
  }

  show(detail: NodelToastDetail) {
    if (!detail.message.trim()) {
      return '';
    }
    if (!this.isConnected && detail.persistent !== true) {
      return '';
    }

    const id = detail.id || `toast-${Date.now()}-${(this.sequence += 1)}`;
    const existing = this.toasts.findIndex((toast) => toast.id === id);
    const previous = this.toasts[existing];
    if (existing < 0) {
      this.previousFocus.set(id, this.ownerDocument.activeElement);
      this.toastLabels.set(id, `nodel-toast-message-${this.hostId}-${++this.labelSequence}`);
    }
    const toast: ToastItem = {
      id,
      message: detail.message,
      detail: detail.detail ?? '',
      tone: normalizeToastTone(detail.tone),
      durationMs: detail.durationMs ?? (existing >= 0 ? updateToastDurationMs : defaultToastDurationMs),
      persistent: detail.persistent ?? false,
      announce: detail.announce ?? true
    };

    if (existing >= 0) {
      this.toasts[existing] = toast;
    } else {
      this.toasts = [...this.toasts, toast];
    }

    this.enforceLimit();
    if (this.toasts.some((item) => item.id === toast.id)) {
      this.schedule(toast);
      if (!toast.announce) {
        this.removeAnnouncements(toast.id);
      } else if (!previous?.announce || previous.message !== toast.message
        || previous.detail !== toast.detail || previous.tone !== toast.tone) {
        this.queueAnnouncement(toast);
      }
    }
    this.render();
    this.applyPendingRemovalFocus();
    return id;
  }

  dismiss(id: string) {
    if (!id) {
      return;
    }

    const timer = this.timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.timers.delete(id);
    }

    const removed = this.toasts.find((toast) => toast.id === id);
    if (!removed) return;
    const toastNode = this.findToastNode(id);
    const active = this.ownerDocument.activeElement;
    const ownedFocus = Boolean(toastNode && active instanceof Node && toastNode.contains(active));
    const removedIndex = this.toasts.findIndex((toast) => toast.id === id);
    this.toasts = this.toasts.filter((toast) => toast.id !== id);
    this.removeAnnouncements(id);
    this.render();
    if (ownedFocus) {
      const next = this.toasts[removedIndex] ?? this.toasts[removedIndex - 1];
      const close = next && this.findCloseButton(next.id);
      if (close) close.focus({ preventScroll: true });
      else this.restorePriorFocus(removed.id);
    }
    this.previousFocus.delete(id);
    this.toastLabels.delete(id);
  }

  private schedule(toast: ToastItem) {
    const existingTimer = this.timers.get(toast.id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      this.timers.delete(toast.id);
    }

    if (toast.persistent) {
      return;
    }

    const timer = window.setTimeout(() => this.dismiss(toast.id), Math.max(0, toast.durationMs));
    this.timers.set(toast.id, timer);
  }

  private enforceLimit() {
    let removedFocusedId: string | null = null;
    let removedIndex = -1;
    while (this.toasts.length > MAX_NODEL_TOASTS) {
      const index = this.toasts.findIndex((toast) => !toast.persistent);
      const removeIndex = index >= 0 ? index : 0;
      const [removed] = this.toasts.splice(removeIndex, 1);
      if (!removed) {
        return;
      }
      const timer = this.timers.get(removed.id);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        this.timers.delete(removed.id);
      }
      const active = this.ownerDocument.activeElement;
      const node = this.findToastNode(removed.id);
      if (removedFocusedId === null && node && active instanceof Node && node.contains(active)) {
        removedFocusedId = removed.id;
        removedIndex = removeIndex;
      }
      if (removed.id !== removedFocusedId) this.previousFocus.delete(removed.id);
      this.removeAnnouncements(removed.id);
      this.toastLabels.delete(removed.id);
    }
    if (removedFocusedId !== null) {
      const next = this.toasts[removedIndex] ?? this.toasts[removedIndex - 1];
      this.pendingRemovalFocus = { removedId: removedFocusedId, targetId: next?.id ?? null };
    }
  }

  private handleClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const closeButton = target.closest<HTMLElement>('[data-toast-dismiss]');
    if (!closeButton || !this.contains(closeButton)) {
      return;
    }

    this.dismiss(closeButton.dataset.toastDismiss ?? '');
  };

  private render() {
    const list = this.querySelector<HTMLElement>('[data-toast-list]');
    if (!list) return;
    list.hidden = this.toasts.length === 0;
    const active = this.ownerDocument.activeElement;
    const activeId = active instanceof HTMLElement && this.contains(active)
      ? active.closest<HTMLElement>('[data-toast-dismiss]')?.dataset.toastDismiss : undefined;
    list.innerHTML = this.toasts.map((toast) => {
      const detail = toast.detail
        ? `<div class="nodel-toast-detail">${escapeHtml(toast.detail)}</div>`
        : '';

      return `
        <section class="nodel-toast nodel-toast-${toast.tone}" data-toast-id="${escapeHtml(toast.id)}" role="group" aria-labelledby="${escapeHtml(this.toastLabels.get(toast.id) ?? '')}">
          <span class="nodel-toast-icon" aria-hidden="true">${toneIconMarkup[toast.tone]}</span>
          <div class="nodel-toast-body">
            <div class="nodel-toast-message" id="${escapeHtml(this.toastLabels.get(toast.id) ?? '')}">${escapeHtml(toast.message)}</div>
            ${detail}
          </div>
          <button class="nodel-toast-close" type="button" data-toast-dismiss="${escapeHtml(toast.id)}" aria-label="Dismiss notification">${closeIconMarkup}</button>
        </section>
      `;
    }).join('');
    if (activeId && this.toasts.some((toast) => toast.id === activeId)) {
      this.findCloseButton(activeId)?.focus({ preventScroll: true });
    }
  }

  private restorePriorFocus(id: string) {
    const previous = this.previousFocus.get(id);
    if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(':disabled,[aria-disabled="true"]')) {
      previous.focus({ preventScroll: true });
    }
  }

  private findToastNode(id: string) {
    return Array.from(this.querySelectorAll<HTMLElement>('[data-toast-id]')).find((toast) => toast.dataset.toastId === id);
  }

  private findCloseButton(id: string) {
    return Array.from(this.querySelectorAll<HTMLElement>('[data-toast-dismiss]')).find((button) => button.dataset.toastDismiss === id);
  }

  private queueAnnouncement(toast: ToastItem) {
    if (!this.isConnected || !toast.announce) return;
    const text = [toast.message, toast.detail].filter(Boolean).join('. ');
    // A later edit updates the visual toast, not an announcement already queued for it.
    this.announcementQueue.push({ id: toast.id, text, tone: toast.tone });
    this.scheduleAnnouncementFrame();
  }

  private removeAnnouncements(id: string) {
    this.announcementQueue = this.announcementQueue.filter((entry) => entry.id !== id);
    if (this.activeAnnouncement?.id === id) this.activeAnnouncement = null;
    // Leave the shared frame scheduled so it can drain announcements for other toasts.
  }

  private scheduleAnnouncementFrame() {
    if (this.announcementFrame === null && (this.activeAnnouncement || this.announcementQueue.length)) {
      this.announcementFrame = window.requestAnimationFrame(() => this.flushAnnouncement());
    }
  }

  private flushAnnouncement() {
    this.announcementFrame = null;
    const active = this.activeAnnouncement;
    const current = active ?? this.announcementQueue.shift();
    if (!current) return;
    const channel = current.tone === 'danger' ? 'assertive' : 'polite';
    const announcer = this.querySelector<HTMLElement>(`[data-toast-announcer="${channel}"]`);
    if (announcer) announcer.textContent = active ? current.text : '';
    this.activeAnnouncement = !active && announcer ? current : null;
    this.scheduleAnnouncementFrame();
  }

  private applyPendingRemovalFocus() {
    const pending = this.pendingRemovalFocus;
    this.pendingRemovalFocus = null;
    if (!pending) return;
    const next = pending.targetId && this.findCloseButton(pending.targetId);
    if (next) next.focus({ preventScroll: true });
    else this.restorePriorFocus(pending.removedId);
    this.previousFocus.delete(pending.removedId);
  }
}

if (!customElements.get('nodel-toast-host')) {
  customElements.define('nodel-toast-host', NodelToastHost);
}

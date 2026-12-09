import {
  NODEL_NAVIGATION_CHANGE,
  NODEL_NAV_SELECT,
  type NodelNavigationChangeDetail,
  type NodelNavigationHost,
  type NodelNavItem,
  type NodelNavSelectDetail
} from '../navigation/navigation';
import { renderFontAwesomeIcon, uiIcons } from '../icons/fontawesome';
import { getNodePathName, getSimpleName } from '../utils/node-name';
import { safeImageSrc } from '../utils/urls';
import { getNodeDetails } from '../api/nodel-host-client';
import './nodel-host-icon';
import { NODEL_APP_TITLE_CHANGE, type NodelAppTitleChangeDetail, type NodelAppTitleHost } from '../data/app-title';

type NavigationAppElement = HTMLElement & NodelNavigationHost & NodelAppTitleHost;

function selectorString(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export class NodelToolbar extends HTMLElement {
  static observedAttributes = ['title', 'icon-src', 'icon-alt', 'show-host-icon'];

  private appNode: NavigationAppElement | null = null;
  private activePageId = '';
  private navItems: NodelNavItem[] = [];
  private navNode: HTMLElement | null = null;
  private navContainerNode: HTMLElement | null = null;
  private openGroupId = '';
  private shellReady = false;
  private autoTitle = '';
  private appSignalTitle: string | null = null;
  private titleLoadToken = 0;
  private iconNode: HTMLImageElement | null = null;
  private hostIconNode: HTMLElement | null = null;
  private titleNode: HTMLElement | null = null;
  private actionsNode: HTMLElement | null = null;
  private stickyMedia: MediaQueryList | null = null;
  private stickyResizeObserver: ResizeObserver | null = null;
  private ownedScrollPadding = '';

  connectedCallback() {
    this.appNode = this.closest('nodel-app');
    this.appSignalTitle = this.appNode?.getSignalTitle?.() ?? null;
    this.render();
    void this.loadDefaultTitle();
    this.addEventListener('click', this.handleClick);
    this.addEventListener('keydown', this.handleKeydown);
    this.appNode?.addEventListener(NODEL_NAVIGATION_CHANGE, this.handleNavigationChange as EventListener);
    this.appNode?.addEventListener(NODEL_APP_TITLE_CHANGE, this.handleAppTitleChange as EventListener);
    document.addEventListener('click', this.handleDocumentClick);
    document.addEventListener('keydown', this.handleDocumentKeydown);
    window.addEventListener('resize', this.positionOpenGroupMenu);
    window.addEventListener('scroll', this.positionOpenGroupMenu, true);
    this.connectStickyToolbar();
    this.syncNavigationFromApp();
  }

  disconnectedCallback() {
    this.titleLoadToken += 1;
    this.removeEventListener('click', this.handleClick);
    this.removeEventListener('keydown', this.handleKeydown);
    this.appNode?.removeEventListener(NODEL_NAVIGATION_CHANGE, this.handleNavigationChange as EventListener);
    this.appNode?.removeEventListener(NODEL_APP_TITLE_CHANGE, this.handleAppTitleChange as EventListener);
    document.removeEventListener('click', this.handleDocumentClick);
    document.removeEventListener('keydown', this.handleDocumentKeydown);
    window.removeEventListener('resize', this.positionOpenGroupMenu);
    window.removeEventListener('scroll', this.positionOpenGroupMenu, true);
    this.disconnectStickyToolbar();
    this.appNode = null;
    this.appSignalTitle = null;
  }

  private connectStickyToolbar() {
    if (!this.hasAttribute('data-nodel-sticky-toolbar') || typeof window.matchMedia !== 'function') {
      return;
    }

    this.stickyMedia = window.matchMedia('(max-width: 639px), (max-height: 480px) and (orientation: landscape)');
    this.stickyMedia.addEventListener('change', this.updateStickyToolbarHeight);
    if (typeof ResizeObserver !== 'undefined') {
      this.stickyResizeObserver = new ResizeObserver(this.updateStickyToolbarHeight);
      this.stickyResizeObserver.observe(this, { box: 'border-box' });
    }
    document.addEventListener('focusin', this.keepFocusedContentVisible, true);
    this.updateStickyToolbarHeight();
  }

  private disconnectStickyToolbar() {
    this.stickyMedia?.removeEventListener('change', this.updateStickyToolbarHeight);
    this.stickyResizeObserver?.disconnect();
    document.removeEventListener('focusin', this.keepFocusedContentVisible, true);
    this.stickyMedia = null;
    this.stickyResizeObserver = null;
    this.releaseStickyToolbarHeight();
  }

  private updateStickyToolbarHeight = () => {
    if (!this.stickyMedia?.matches || !this.isConnected) {
      this.releaseStickyToolbarHeight();
      return;
    }

    this.ownedScrollPadding = `calc(${this.getBoundingClientRect().height}px + var(--nodel-sticky-safe-area-top, env(safe-area-inset-top, 0px)))`;
    document.documentElement.style.setProperty('--nodel-sticky-toolbar-height', this.ownedScrollPadding);
  };

  private releaseStickyToolbarHeight() {
    if (!this.ownedScrollPadding) {
      return;
    }
    const rootStyle = document.documentElement.style;
    if (rootStyle.getPropertyValue('--nodel-sticky-toolbar-height') === this.ownedScrollPadding) {
      rootStyle.removeProperty('--nodel-sticky-toolbar-height');
    }
    this.ownedScrollPadding = '';
  }

  private keepFocusedContentVisible = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || this.contains(target)) {
      return;
    }
    for (let ancestor: Element | null = target; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).position === 'fixed') {
        return;
      }
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const activeElement = document.activeElement;
        if (!this.isConnected || !this.stickyMedia?.matches || !target.isConnected || !(activeElement === target || target.contains(activeElement))) {
          return;
        }
        const toolbarBottom = this.getBoundingClientRect().bottom;
        const targetRect = target.getBoundingClientRect();
        if (targetRect.top < toolbarBottom && targetRect.bottom > 0) {
          const scrollRoot = document.scrollingElement;
          if (scrollRoot) {
            scrollRoot.scrollTop -= Math.ceil(toolbarBottom - targetRect.top);
          }
        }
      });
    });
  };

  attributeChangedCallback() {
    if (this.isConnected) {
      this.render();
      void this.loadDefaultTitle();
    }
  }

  private render() {
    const title = this.getAttribute('title') ?? this.appSignalTitle ?? this.autoTitle;
    const hasTitle = title.trim().length > 0;
    const authoredIconSrc = this.getAttribute('icon-src');
    const iconSrc = authoredIconSrc ? safeImageSrc(authoredIconSrc) : null;
    const iconAlt = this.getAttribute('icon-alt') ?? title;
    const children = this.shellReady ? [] : Array.from(this.childNodes);

    if (!this.shellReady) {
      this.innerHTML = `
        <div class="nodel-shell nodel-toolbar-shell">
          <div data-toolbar-brand class="nodel-toolbar-brand">
            <img data-toolbar-icon class="hidden h-12 w-24 shrink-0 object-contain" alt="" />
            <nodel-host-icon data-toolbar-host-icon class="nodel-toolbar-host-icon" hidden href="" title="Browse this host"></nodel-host-icon>
            <span data-toolbar-title class="truncate text-base font-semibold tracking-wide"></span>
          </div>
          <nav data-toolbar-nav class="nodel-toolbar-nav" aria-label="Page navigation">
            <div data-toolbar-nav-list class="nodel-toolbar-nav-list"></div>
          </nav>
          <div data-toolbar-actions class="nodel-toolbar-actions"></div>
        </div>
      `;
      this.iconNode = this.querySelector('[data-toolbar-icon]');
      this.hostIconNode = this.querySelector('[data-toolbar-host-icon]');
      this.titleNode = this.querySelector('[data-toolbar-title]');
      this.navContainerNode = this.querySelector('[data-toolbar-nav]');
      this.navNode = this.querySelector('[data-toolbar-nav-list]');
      this.actionsNode = this.querySelector('[data-toolbar-actions]');
      this.shellReady = true;
      if (this.actionsNode) {
        for (const child of children) {
          this.actionsNode.appendChild(child);
        }
      }
    }

    if (this.iconNode) {
      this.dataset.iconState = authoredIconSrc ? (iconSrc ? 'ready' : 'error') : 'empty';
      if (iconSrc) {
        this.iconNode.src = iconSrc;
        this.iconNode.alt = iconAlt;
        this.iconNode.classList.remove('hidden');
      } else {
        this.iconNode.removeAttribute('src');
        this.iconNode.alt = '';
        this.iconNode.classList.add('hidden');
      }
    }

    if (this.titleNode) {
      this.titleNode.hidden = !hasTitle;
      this.titleNode.textContent = title;
    }

    if (this.hostIconNode) {
      this.hostIconNode.hidden = !this.hasAttribute('show-host-icon');
      this.hostIconNode.setAttribute('host', window.location.host);
      this.hostIconNode.setAttribute('icon-host', window.location.host);
      this.hostIconNode.setAttribute('href', `${window.location.protocol}//${window.location.host}/`);
      this.hostIconNode.setAttribute('title', 'Browse this host');
      this.hostIconNode.setAttribute('alt', 'Browse this host');
    }

    this.renderNavigation();
  }

  private async loadDefaultTitle() {
    const token = ++this.titleLoadToken;

    if (this.hasAttribute('title') || this.appSignalTitle !== null || !getNodePathName()) {
      this.autoTitle = '';
      this.render();
      return;
    }

    try {
      const data = await getNodeDetails();
      if (token !== this.titleLoadToken || this.hasAttribute('title')) {
        return;
      }

      const name = typeof data.name === 'string' ? getSimpleName(data.name).trim() : '';
      if (name) {
        this.autoTitle = name;
        this.render();
      }
    } catch {
      // Host-level pages intentionally have no title, and node title lookup is best-effort.
    }
  }

  private handleClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const groupButton = target.closest<HTMLElement>('[data-nav-group-id]');
    if (groupButton && this.contains(groupButton)) {
      event.preventDefault();
      event.stopPropagation();
      const groupId = groupButton.dataset.navGroupId ?? '';
      const opening = this.openGroupId !== groupId;
      this.openGroupId = opening ? groupId : '';
      this.renderNavigation();
      if (opening) {
        queueMicrotask(() => this.focusOpenGroupItem(groupId));
      }
      return;
    }

    const pageButton = target.closest<HTMLElement>('[data-nav-page-id]');
    if (pageButton && this.contains(pageButton)) {
      event.preventDefault();
      event.stopPropagation();
      const pageId = pageButton.dataset.navPageId ?? '';
      this.openGroupId = '';
      this.dispatchEvent(
        new CustomEvent<NodelNavSelectDetail>(NODEL_NAV_SELECT, {
          bubbles: true,
          detail: { pageId }
        })
      );
      return;
    }
  };

  private handleKeydown = (event: KeyboardEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    const groupButton = target.closest<HTMLElement>('[data-nav-group-id]');
    if (groupButton && this.contains(groupButton)) {
      const groupId = groupButton.dataset.navGroupId ?? '';
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.openGroupId = groupId;
        this.renderNavigation();
        queueMicrotask(() => this.focusOpenGroupItem(groupId, event.key === 'ArrowUp' ? 'last' : 'active'));
      }
      return;
    }

    const menu = target.closest<HTMLElement>('[data-nav-group-menu-id]');
    if (!menu || !this.contains(menu)) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      const groupId = menu.dataset.navGroupMenuId ?? '';
      this.openGroupId = '';
      this.renderNavigation();
      queueMicrotask(() => this.querySelector<HTMLElement>(`[data-nav-group-id="${selectorString(groupId)}"]`)?.focus());
      return;
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }

    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (items.length === 0) {
      return;
    }
    const current = items.indexOf(target);
    let next = 0;
    if (event.key === 'End') {
      next = items.length - 1;
    } else if (event.key === 'ArrowUp') {
      next = current <= 0 ? items.length - 1 : current - 1;
    } else if (event.key === 'ArrowDown') {
      next = current < 0 || current >= items.length - 1 ? 0 : current + 1;
    }
    event.preventDefault();
    items[next]?.focus();
  };

  private handleDocumentClick = (event: MouseEvent) => {
    const target = event.target;
    if (target instanceof Node && this.contains(target)) {
      return;
    }

    this.closeOpenGroup();
  };

  private handleDocumentKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.closeOpenGroup();
    }
  };

  private handleNavigationChange = (event: CustomEvent<NodelNavigationChangeDetail>) => {
    this.navItems = event.detail.items;
    this.activePageId = event.detail.activePageId;
    this.renderNavigation();
  };

  private handleAppTitleChange = (event: CustomEvent<NodelAppTitleChangeDetail>) => {
    this.appSignalTitle = event.detail.title;
    this.render();
    void this.loadDefaultTitle();
  };

  private syncNavigationFromApp() {
    const state = this.appNode?.getNavigationState?.();
    if (!state) {
      return;
    }

    this.navItems = state.items;
    this.activePageId = state.activePageId;
    this.renderNavigation();
  }

  private closeOpenGroup() {
    if (!this.openGroupId) {
      return;
    }

    this.openGroupId = '';
    this.renderNavigation();
  }

  private positionOpenGroupMenu = () => {
    if (!this.openGroupId) {
      return;
    }

    const groupButton = Array.from(this.querySelectorAll<HTMLElement>('[data-nav-group-id]')).find(
      (button) => button.dataset.navGroupId === this.openGroupId
    );
    const menu = Array.from(this.querySelectorAll<HTMLElement>('[data-nav-group-menu-id]')).find(
      (element) => element.dataset.navGroupMenuId === this.openGroupId
    );
    if (!groupButton || !menu) {
      return;
    }

    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const groupRect = groupButton.getBoundingClientRect();
    const belowTop = groupRect.bottom + 8;
    const belowSpace = Math.max(0, viewportHeight - belowTop - 16);
    const aboveSpace = Math.max(0, groupRect.top - 8 - 16);

    if (window.innerWidth < 640) {
      const top = Math.max(0, Math.min(belowTop, Math.max(0, viewportHeight - 48)));
      menu.dataset.menuPlacement = 'below';
      menu.style.removeProperty('max-height');
      menu.style.setProperty('--nodel-toolbar-menu-top', `${top}px`);
      return;
    }

    const placeAbove = menu.scrollHeight > belowSpace && aboveSpace > belowSpace;
    const availableSpace = placeAbove ? aboveSpace : belowSpace;
    menu.dataset.menuPlacement = placeAbove ? 'above' : 'below';
    menu.style.maxHeight = `${availableSpace}px`;
  };

  private renderNavigation() {
    if (!this.navNode || !this.navContainerNode) {
      return;
    }

    const focusToken = this.navigationFocusToken(document.activeElement);

    this.navNode.innerHTML = '';

    if (this.navItems.length === 0) {
      this.navContainerNode.hidden = true;
      return;
    }

    this.navContainerNode.hidden = false;

    for (const item of this.navItems) {
      if (item.type === 'group') {
        this.navNode.appendChild(this.createGroupItem(item));
      } else {
        this.navNode.appendChild(this.createPageButton(item));
      }
    }

    this.positionOpenGroupMenu();
    this.restoreNavigationFocus(focusToken);
  }

  private navigationFocusToken(element: Element | null) {
    if (!(element instanceof HTMLElement) || !this.contains(element)) {
      return null;
    }
    const pageId = element.dataset.navPageId;
    if (pageId) {
      return `page:${pageId}`;
    }
    const groupId = element.dataset.navGroupId;
    if (groupId) {
      return `group:${groupId}`;
    }
    return null;
  }

  private restoreNavigationFocus(token: string | null) {
    if (!token) {
      return;
    }
    const [type, id] = token.split(':');
    const selector = type === 'group'
      ? `[data-nav-group-id="${selectorString(id ?? '')}"]`
      : `[data-nav-page-id="${selectorString(id ?? '')}"]`;
    queueMicrotask(() => this.querySelector<HTMLElement>(selector)?.focus());
  }

  private focusOpenGroupItem(groupId: string, preference: 'active' | 'last' = 'active') {
    const menu = this.querySelector<HTMLElement>(`[data-nav-group-menu-id="${selectorString(groupId)}"]`);
    if (!menu || menu.hidden) {
      return;
    }
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const active = items.find((item) => item.dataset.navPageId === this.activePageId);
    const target = preference === 'last' ? items[items.length - 1] : active ?? items[0];
    target?.focus();
  }

  private createPageButton(item: NodelNavItem) {
    if (item.type !== 'page') {
      throw new Error('Expected page navigation item');
    }

    const button = document.createElement('button');
    const active = item.id === this.activePageId;
    button.type = 'button';
    button.dataset.navPageId = item.id;
    button.textContent = item.title;
    button.className = this.navButtonClass(active);
    button.setAttribute('aria-current', active ? 'page' : 'false');
    return button;
  }

  private createGroupItem(item: NodelNavItem) {
    if (item.type !== 'group') {
      throw new Error('Expected group navigation item');
    }

    const group = document.createElement('div');
    const menuId = `nodel-menu-${item.id}`;
    const open = this.openGroupId === item.id;
    const active = item.children.some((child) => child.type === 'page' && child.id === this.activePageId);
    group.className = 'nodel-toolbar-nav-group';

    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.navGroupId = item.id;
    button.className = this.navButtonClass(active);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-controls', menuId);

    const label = document.createElement('span');
    label.className = 'truncate';
    label.textContent = item.title;

    const icon = document.createElement('span');
    icon.className = 'nodel-toolbar-group-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = renderFontAwesomeIcon(uiIcons.chevronDown, 'h-3 w-3');

    button.append(label, icon);

    const menu = document.createElement('div');
    menu.id = menuId;
    menu.dataset.navGroupMenuId = item.id;
    menu.hidden = !open;
    menu.role = 'menu';
    menu.className = 'nodel-popover nodel-toolbar-group-menu';

    for (const child of item.children) {
      if (child.type !== 'page') {
        continue;
      }

      const childButton = this.createPageButton(child);
      childButton.role = 'menuitem';
      childButton.className = this.menuButtonClass(child.id === this.activePageId);
      menu.appendChild(childButton);
    }

    group.appendChild(button);
    group.appendChild(menu);
    return group;
  }

  private navButtonClass(active: boolean) {
    const base = 'nodel-button';
    return active
      ? `${base} nodel-button-primary`
      : `${base} nodel-button-ghost text-nodel-muted`;
  }

  private menuButtonClass(active: boolean) {
    return active ? 'nodel-menu-item nodel-menu-item-active' : 'nodel-menu-item text-nodel-muted';
  }
}

if (!customElements.get('nodel-toolbar')) {
  customElements.define('nodel-toolbar', NodelToolbar);
}

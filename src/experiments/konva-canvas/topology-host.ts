/// <reference types="vite/client" />

import { observeNodelVisibility } from '../../data/visibility-scope';
import { observeConnectivity } from '../../data/connectivity';
import { NODEL_NAVIGATION_CHANGE } from '../../navigation/navigation';
import type * as sessionModule from './preview-session';
import type * as shellModule from './startup-shell';

export interface TopologyMount {
  /** Current pathname, without a compatibility alias to any other page. */
  readonly storagePathname: string;
  /** Re-enable automatic activation; Nodel visibility still takes precedence. */
  activate(): void;
  suspend(): void;
  dispose(): void;
}

const mounts = new WeakMap<HTMLElement, TopologyMount>();
const pathnameCheckMs = 250;
type Stylesheet = { link: HTMLLinkElement; loaded: boolean; ready: Promise<void>; invalidate(): void };
type StylesheetSlot = { retries: number; current: Stylesheet | undefined };
const styles = new WeakMap<Document, Map<string, StylesheetSlot>>();

function loadStylesheet(doc: Document, href: string) {
  const sheets = styles.get(doc) ?? new Map<string, StylesheetSlot>();
  styles.set(doc, sheets);
  const slot = sheets.get(href) ?? { retries: 0, current: undefined };
  sheets.set(href, slot);
  if (slot.current?.link.isConnected) return slot.current;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  const url = new URL(href, doc.baseURI);
  // A corrupt HTTP 200 may have been cached. Request a fresh URL on retry,
  // but leave the successful content-addressed asset shared and cacheable.
  if (slot.retries) url.searchParams.set('topology-style-retry', String(slot.retries));
  link.href = url.href;
  link.dataset.topologyStylesheet = '';
  const sheet: Stylesheet = {
    link,
    loaded: false,
    ready: new Promise<void>((resolve, reject) => {
      const listeners = new AbortController();
      link.addEventListener('load', () => { listeners.abort(); sheet.loaded = true; resolve(); }, { signal: listeners.signal });
      link.addEventListener('error', () => {
        listeners.abort();
        sheet.invalidate();
        reject(new Error('Topology stylesheet unavailable.'));
      }, { signal: listeners.signal });
    }),
    invalidate() {
      if (slot.current !== sheet) return;
      slot.current = undefined;
      slot.retries += 1;
      link.remove();
    }
  };
  slot.current = sheet;
  doc.head.append(link);
  return sheet;
}

type Modules = [typeof sessionModule, typeof shellModule, { default: string } | undefined];
interface LoadAttempt {
  modules?: Modules;
  styleHref?: string;
  stylesheet?: Stylesheet;
  styled?: boolean;
  map?: HTMLElement;
  viewport?: HTMLElement;
  shell?: shellModule.TopologyStartupShell;
  session?: ReturnType<typeof sessionModule.createPreviewSession>;
}

/** Own one real topology session while this host is connected to its page. */
export function mountTopology(root: HTMLElement): TopologyMount {
  const existing = mounts.get(root);
  if (existing) return existing;

  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  // Query and fragment are not sources or storage identities for a hosted map.
  const url = new URL(win.location.href);
  url.search = url.hash = '';
  const prepopulated = root.matches('main.experiment-shell') ? root : root.querySelector<HTMLElement>(':scope > main.experiment-shell');
  const authoredInert = root.hasAttribute('inert');
  const lifetime = new AbortController();
  const navigation = (win as Window & { navigation?: EventTarget }).navigation;
  let enabled = true;
  let retained = false;
  let browserOffline = win.navigator.onLine === false;
  let sharedOffline = false;
  let offline = browserOffline;
  let disposed = false;
  let visible = false;
  let failed = false;
  let attempt: LoadAttempt | undefined;
  let stopObserving: (() => void) | undefined;
  let pathnameCheck: number | undefined;
  let resize: ResizeObserver | undefined;
  let status: HTMLElement | undefined;
  let message: HTMLElement | undefined;
  let controls: HTMLElement | undefined;

  // Avoid acquiring connectivity probes for pages that have never been active.
  // The shared scope still verifies app ownership and Nodel connectivity.
  const canObserve = () => !disposed && enabled && !retained && root.isConnected && !doc.hidden && win.navigator.onLine !== false &&
    win.location.pathname === url.pathname && !root.closest('nodel-page[hidden], nodel-app nodel-page:not([active])');
  const canActivate = () => !offline && visible && canObserve();
  const isCurrent = (load: LoadAttempt) => !disposed && attempt === load && root.isConnected && win.location.pathname === url.pathname;
  const drawable = (load: LoadAttempt) => {
    if (!load.styled || !load.map?.isConnected || !load.viewport) return false;
    const { width, height } = load.viewport.getBoundingClientRect();
    return width > 0 && height > 0;
  };

  function showStatus(error: boolean) {
    if (!status) {
      status = doc.createElement('div');
      status.dataset.topologyHostStatus = '';
      status.className = 'nodel-alert nodel-alert-md m-3';
      message = doc.createElement('p');
      message.setAttribute('role', 'status');
      controls = doc.createElement('div');
      const actions = doc.createElement('div');
      actions.className = 'nodel-component-fallback-actions mt-2';
      const button = (label: string, action: () => void) => {
        const control = doc.createElement('button');
        control.type = 'button';
        control.className = 'nodel-button';
        control.textContent = label;
        control.addEventListener('click', () => { if (failed && canActivate()) action(); }, { signal: lifetime.signal });
        return control;
      };
      actions.append(button('Retry', () => { failed = false; sync(); }), button('Reload page', () => win.location.reload()));
      controls.append(actions);
      status.append(message, controls);
      root.prepend(status);
    }
    if (status.hidden) status.hidden = false;
    status.classList.toggle('nodel-alert-danger', error);
    if (controls!.hidden === error) controls!.hidden = !error;
    const text = error ? 'Topology could not be loaded. Retry, or reload the page if the problem continues.' : 'Loading topology…';
    if (message!.textContent !== text) message!.textContent = text;
  }

  function stopSizeWatch() {
    resize?.disconnect();
    resize = undefined;
  }

  function startPathnameWatch() {
    if (navigation || pathnameCheck !== undefined) return;
    // Same-hash replaceState can be silent without the Navigation API.
    // While suspended, syncVisibility rechecks the path on the next event.
    pathnameCheck = win.setInterval(() => {
      if (win.location.pathname !== url.pathname) mount.dispose();
    }, pathnameCheckMs);
  }

  function stopPathnameWatch() {
    if (pathnameCheck === undefined) return;
    win.clearInterval(pathnameCheck);
    pathnameCheck = undefined;
  }

  function releaseAttempt() {
    const retiring = attempt;
    attempt = undefined; // Invalidate callbacks before any teardown can trigger one.
    stopPathnameWatch();
    stopSizeWatch();
    try {
      if (retiring?.session) retiring.session.dispose();
      else retiring?.shell?.dispose();
    } catch { /* A failed setup must not retain its markup or hide the recovery UI. */ }
    finally { if (retiring?.map && retiring.map !== prepopulated) retiring.map.remove(); }
  }

  function fail(load: LoadAttempt) {
    if (!isCurrent(load)) return;
    failed = true;
    releaseAttempt();
    if (canActivate()) showStatus(true);
  }

  function launch() {
    root.dataset.topologyHost = '';
    showStatus(false);
    const load: LoadAttempt = attempt = {};
    startPathnameWatch();
    void import('./topology-map.css?url').then(({ default: href }) => {
      if (!isCurrent(load)) return;
      load.styleHref = href;
      syncVisibility();
    }).catch(() => fail(load));
    void Promise.all([import('./preview-session'), import('./startup-shell'), prepopulated ? undefined : import('./topology-shell.html?raw')])
      .then(modules => {
        if (!isCurrent(load)) return;
        load.modules = modules;
        syncVisibility();
      }).catch(() => fail(load));
  }

  function stopVisibility() {
    visible = false;
    const release = stopObserving;
    stopObserving = undefined;
    release?.();
  }

  function syncConnectivity() {
    const next = browserOffline || sharedOffline || win.navigator.onLine === false;
    if (offline === next) return;
    offline = next;
    if (next) {
      // Freeze input and draws before revoking routes. Both the browser and
      // the shared runtime monitor may signal the same outage.
      sync();
      attempt?.session?.offline();
    }
    syncVisibility();
  }

  function syncVisibility() {
    if (disposed) return;
    if (!root.isConnected || win.location.pathname !== url.pathname) { mount.dispose(); return; }
    if (!canObserve()) {
      stopVisibility();
    } else if (!stopObserving) {
      // Losing ownership while connectivity is already false still has to
      // unsubscribe. The connectivity-aware value alone cannot express this.
      let owned = false;
      const releaseOwner = observeNodelVisibility(root, next => {
        owned = next;
        if (!next && stopObserving) { stopVisibility(); sync(); }
      }, { suspendOnConnectivity: false });
      if (!owned) releaseOwner();
      else {
        const releaseVisibility = observeNodelVisibility(root, next => { visible = next; sync(); });
        stopObserving = () => { releaseVisibility(); releaseOwner(); };
      }
    }
    sync();
  }

  function sync() {
    if (disposed) return;
    if (!canActivate()) {
      root.toggleAttribute('inert', true);
      stopPathnameWatch();
      stopSizeWatch();
      attempt?.session?.suspend();
      return;
    }
    root.toggleAttribute('inert', authoredInert);
    if (failed) { showStatus(true); return; }
    if (!attempt) { launch(); return; }
    startPathnameWatch();
    const load = attempt;
    try {
      if (load.styleHref && !load.stylesheet) {
        load.stylesheet = loadStylesheet(doc, load.styleHref);
        void load.stylesheet.ready.then(() => { if (isCurrent(load)) syncVisibility(); }).catch(() => fail(load));
      }
      if (!load.styled && load.stylesheet?.loaded) {
        // Check the actual connected host while it owns activation. A valid
        // stylesheet and an empty/resizing viewport are independent states.
        if (!load.stylesheet.link.isConnected || win.getComputedStyle(root).getPropertyValue('--nodel-topology-style-ready').trim() !== '1') {
          load.stylesheet.invalidate();
          fail(load);
          return;
        }
        load.styled = true;
      }
      if (!load.modules) return;
      if (!load.session) {
        const [{ createPreviewSession }, { createTopologyStartupShell }, markup] = load.modules;
        const template = doc.createElement('template');
        if (markup) template.innerHTML = markup.default;
        const fragment = template.content.querySelector<HTMLElement>('main.experiment-shell');
        if (!prepopulated && !fragment) throw new Error('Topology shell unavailable.');
        // Adopt into the window's document before creating a session. A
        // template document has no defaultView even if its template does.
        const map = load.map = prepopulated ?? doc.importNode(fragment!, true);
        const viewport = map.querySelector<HTMLElement>('#diagram') ?? prepopulated;
        if (!viewport) throw new Error('Topology viewport unavailable.');
        load.viewport = viewport;
        const shell = load.shell = createTopologyStartupShell(map, win, Date.now(), 0, { localMode: true, suspended: true });
        load.session = createPreviewSession(map, shell, { url, hosted: true, visible: canActivate,
          renderable: () => drawable(load), failed: () => fail(load) });
      }
      // Asset and discovery work overlap, but only insert trusted markup once
      // the stylesheet is applied and the page still owns activation.
      if (load.styled) {
        if (status && !status.hidden) status.hidden = true;
        if (!load.map!.isConnected) root.append(load.map!);
      }
      if (!resize && load.map!.isConnected && typeof ResizeObserver !== 'undefined') {
        resize = new ResizeObserver(sync);
        resize.observe(load.viewport!);
      }
      load.session.resume();
      if (isCurrent(load)) load.session.viewportChanged();
    } catch { fail(load); }
  }

  const observer = new MutationObserver(records => {
    if (!root.isConnected || records.some(record => record.target.contains(root))) syncVisibility();
  });
  observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'active'] });
  const listeners = { signal: lifetime.signal, capture: true };
  doc.addEventListener(NODEL_NAVIGATION_CHANGE, syncVisibility, listeners);
  doc.addEventListener('visibilitychange', syncVisibility, listeners);
  win.addEventListener('resize', syncVisibility, listeners);
  win.addEventListener('hashchange', syncVisibility, listeners);
  win.addEventListener('popstate', syncVisibility, listeners);
  // Navigation API browsers notify for same-document replaceState as well.
  navigation?.addEventListener('currententrychange', syncVisibility, listeners);
  win.addEventListener('online', () => { browserOffline = false; syncConnectivity(); syncVisibility(); }, listeners);
  win.addEventListener('offline', () => {
    browserOffline = true;
    syncConnectivity();
  }, listeners);
  win.addEventListener('pagehide', event => {
    if (!event.persisted) { mount.dispose(); return; }
    retained = true;
    syncVisibility();
  }, listeners);
  win.addEventListener('pageshow', event => {
    if (event.persisted) { retained = false; syncVisibility(); }
  }, listeners);

  const mount: TopologyMount = {
    storagePathname: url.pathname,
    activate() { enabled = true; syncVisibility(); },
    suspend() { enabled = false; syncVisibility(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      mounts.delete(root);
      lifetime.abort();
      observer.disconnect();
      stopConnectivity();
      stopVisibility();
      releaseAttempt();
      status?.remove();
      delete root.dataset.topologyHost;
      root.toggleAttribute('inert', authoredInert);
    }
  };
  mounts.set(root, mount);
  const stopConnectivity = observeConnectivity(state => { sharedOffline = state.offline; syncConnectivity(); });
  syncVisibility();
  return mount;
}

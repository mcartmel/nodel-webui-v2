import { observeNodelVisibility } from '../../data/visibility-scope';
import type * as sessionModule from './preview-session';
import type * as shellModule from './startup-shell';
import type { TopologySource } from './preview-session';

export interface TopologyMount {
  /** Current pathname, without a compatibility alias to any other page. */
  readonly storagePathname: string;
  /** Re-enable automatic activation; Nodel visibility still takes precedence. */
  activate(): void;
  suspend(): void;
  dispose(): void;
}

const mounts = new WeakMap<HTMLElement, { source: TopologySource; mount: TopologyMount }>();

/** Mount prepopulated canvas markup. Hidden/inactive pages never import the canvas or start discovery. */
export function mountTopology(root: HTMLElement, options: { source?: TopologySource } = {}): TopologyMount {
  const source = options.source ?? 'local';
  const existing = mounts.get(root);
  if (existing) {
    if (source !== existing.source) throw new Error('Dispose the topology mount before changing its source.');
    return existing.mount;
  }

  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const url = new URL(win.location.href);
  let disposed = false;
  let enabled = true;
  let visible = false;
  let loading = false;
  let loadFailed = false;
  let session: ReturnType<typeof sessionModule.createPreviewSession> | undefined;
  let modules: [typeof sessionModule, typeof shellModule] | undefined;
  let stopObserving: (() => void) | undefined;
  const authoredInert = root.hasAttribute('inert');
  const lifetime = new AbortController();

  // The shared visibility scope starts connectivity probes when it gains its first
  // subscriber. Check passive facts first; the scope still verifies page ownership
  // and Nodel connectivity before any activation.
  const canObserve = () => !disposed && enabled && root.isConnected && !doc.hidden && win.navigator.onLine !== false &&
    win.location.pathname === url.pathname && !root.closest('nodel-page[hidden], nodel-app nodel-page:not([active])');
  const canActivate = () => visible && canObserve();

  function stopVisibility() {
    visible = false;
    stopObserving?.();
    stopObserving = undefined;
  }

  function syncVisibility() {
    if (!canObserve()) {
      stopVisibility();
      sync();
    } else if (!stopObserving) {
      // Track ownership independently: losing it while offline doesn't change
      // the connectivity-aware observer's already-false visibility.
      let owned = false;
      const releaseOwner = observeNodelVisibility(root, next => {
        owned = next;
        if (!next && stopObserving) { stopVisibility(); sync(); }
      }, { suspendOnConnectivity: false });
      if (!owned) {
        releaseOwner(); // Initial notification is synchronous; don't retain an unclaimed page.
        sync();
        return;
      }
      const releaseVisibility = observeNodelVisibility(root, next => { visible = next; sync(); });
      stopObserving = () => { releaseVisibility(); releaseOwner(); };
    }
  }

  function sync() {
    if (disposed) return;
    if (!canActivate()) {
      root.toggleAttribute('inert', true);
      if (!session) return;
      session.suspend();
      // The retained-document scheduler keeps already-issued I/O alive on freeze for BFCache.
      // Route suspension is stricter: retire the unfinished generation and its requests.
      if (!session.settled || win.location.pathname !== url.pathname) {
        session.dispose();
        session = undefined;
      }
      return;
    }
    root.toggleAttribute('inert', authoredInert);

    if (!modules) {
      if (loadFailed) {
        const failure = root.querySelector<HTMLElement>('.canvas-failure');
        if (failure) { failure.textContent = 'Canvas rendering is unavailable in this browser.'; failure.hidden = false; }
      } else if (!loading) {
        loading = true;
        void Promise.all([import('./preview-session'), import('./startup-shell')]).then(next => {
          modules = next;
          sync();
        }).catch(() => {
          loadFailed = true;
          sync();
        });
      }
      return;
    }

    if (!session) {
      const [{ createPreviewSession }, { createTopologyStartupShell }] = modules;
      const shell = createTopologyStartupShell(root, win, Date.now(), 0, { localMode: source === 'local', suspended: true });
      session = createPreviewSession(root, shell, { url, hosted: true, visible: canActivate });
    }
    session.resume();
  }

  const observer = new MutationObserver(syncVisibility);
  observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'active'] });
  const listeners = { signal: lifetime.signal, capture: true };
  doc.addEventListener('visibilitychange', syncVisibility, listeners);
  win.addEventListener('online', syncVisibility, listeners);
  win.addEventListener('offline', syncVisibility, listeners);

  const mount: TopologyMount = {
    storagePathname: url.pathname,
    activate() { enabled = true; syncVisibility(); },
    suspend() { enabled = false; syncVisibility(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      observer.disconnect();
      stopVisibility();
      session?.suspend();
      session?.dispose();
      session = undefined;
      root.toggleAttribute('inert', authoredInert);
      mounts.delete(root);
    }
  };
  mounts.set(root, { source, mount });
  syncVisibility();
  return mount;
}

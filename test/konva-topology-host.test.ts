// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTopology, type TopologyMount } from '../src/experiments/konva-canvas/topology-host';
import type { PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';
import { reportConnectivityFailure, subscribeConnectivity } from '../src/data/connectivity';
import { claimNodelPageActive, clearNodelPageActive } from '../src/data/visibility-scope';

const doubles = vi.hoisted(() => {
  const localView = {
    renderer: { connected: () => false, mount: () => true, patch: () => {} },
    progress: () => {}, dispose: () => {}, painted: () => {},
    backup: { snapshot: vi.fn(() => ({ layout: { cards: new Map() }, revision: 0, durable: false })), apply: async () => ({ status: 'obsolete' }) }
  };
  const rememberedView = { ...localView, renderer: {
    ...localView.renderer, mountLive: vi.fn(() => true), mountCached: vi.fn(() => true), catchUp: vi.fn(), addHistory: vi.fn()
  } };
  const canvas = {
    bindDiagnostics: vi.fn(), inspectFault: vi.fn(), ownerInView: vi.fn(() => false),
    setNodeDestinations: vi.fn(),
    replayAfterLayout: vi.fn(() => false),
    mountGraph: vi.fn(() => true), createLocalRenderer: vi.fn(async () => localView), createRememberedLocalRenderer: vi.fn(() => rememberedView),
    suspend: vi.fn(), resume: vi.fn(), dispose: vi.fn()
  };
  return {
    canvas, localView, createCanvasRenderer: vi.fn(() => canvas), rendererLoading: vi.fn(), rendererGate: undefined as Promise<void> | undefined,
    suspendToolbar: vi.fn(), unbindToolbar: vi.fn(),
    bindCanvasToolbar: vi.fn(() => ({ suspend: doubles.suspendToolbar, dispose: doubles.unbindToolbar })),
    unbindBackup: vi.fn(), bindLayoutBackup: vi.fn((_controller: PortableLayoutControlHost, _root: ParentNode) => () => { doubles.unbindBackup(); })
  };
});
vi.mock('../src/experiments/konva-canvas/main', async () => {
  doubles.rendererLoading();
  await doubles.rendererGate;
  return { createCanvasRenderer: doubles.createCanvasRenderer };
});
vi.mock('../src/experiments/konva-canvas/canvas-toolbar', () => ({ bindCanvasToolbar: doubles.bindCanvasToolbar }));
vi.mock('../src/experiments/konva-canvas/layout-backup-binding', () => ({ bindLayoutBackup: doubles.bindLayoutBackup }));
vi.mock('../src/experiments/konva-canvas/topology-map.css?url', () => ({ default: '/mock-topology-map.css' }));

const flushVisibility = async () => { await Promise.resolve(); await Promise.resolve(); };

const stylesheet = () => document.head.querySelector<HTMLLinkElement>('link[data-topology-stylesheet]');

async function resolveStyles() {
  await vi.waitFor(() => expect(stylesheet()).not.toBeNull(), { timeout: 3000 });
  // jsdom does not load linked stylesheets. Model application separately
  // from the link event so an empty successful response is testable.
  const style = document.createElement('style');
  style.dataset.mockTopologyStylesheet = '';
  style.textContent = '[data-topology-host] { --nodel-topology-style-ready: 1; }';
  document.head.append(style);
  stylesheet()!.dispatchEvent(new Event('load'));
}

const emptyDiscovery = async (url: RequestInfo | URL) => Response.json(String(url) === '/REST' ? { nodes: {} } : []);

function markup(hidden = false) {
  const page = document.createElement('nodel-page');
  page.hidden = hidden;
  page.innerHTML = `<main class="experiment-shell">
    <div data-topology-scrim><p data-topology-status></p><button data-topology-show-now>Show now</button></div>
    <button data-topology-show-all>Show all</button><span data-fixture-summary></span><p class="canvas-failure" hidden></p>
  </main>`;
  document.body.append(page);
  return { page, root: page.querySelector<HTMLElement>('main')! };
}

function pageTransition(type: 'pagehide' | 'pageshow', persisted: boolean) {
  const event = new Event(type);
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

describe('topology lifecycle ownership', () => {
  let current: TopologyMount | undefined;
  const fetcher = vi.fn<typeof fetch>();

  beforeEach(() => {
    document.body.replaceChildren();
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetcher);
    fetcher.mockImplementation(emptyDiscovery);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 600));
    history.replaceState(null, '', '/isolated-host.html');
  });

  afterEach(() => {
    current?.dispose();
    current = undefined;
    pageTransition('pagehide', false);
    stylesheet()?.remove();
    document.head.querySelector('[data-mock-topology-stylesheet]')?.remove();
    doubles.rendererGate = undefined;
    fetcher.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads nothing on an inactive page and does not construct a canvas after navigation away mid-import', async () => {
    const { root, page } = markup(true);
    let release!: () => void;
    doubles.rendererGate = new Promise(resolve => { release = resolve; });
    current = mountTopology(root);
    await flushVisibility();
    expect(doubles.rendererLoading).not.toHaveBeenCalled();
    expect(stylesheet()).toBeNull();
    expect(root.querySelector('[data-topology-host-status]')).toBeNull();
    expect(root.hasAttribute('inert')).toBe(true);
    page.hidden = false;
    await vi.waitFor(() => expect(doubles.rendererLoading).toHaveBeenCalledTimes(1));
    await resolveStyles();
    page.hidden = true;
    await flushVisibility();
    release();
    await flushVisibility();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();
    expect(window.topologyStartupShell).toBeUndefined();

    page.hidden = false;
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledWith(root, { localMode: true, hosted: true, healthChecksEnabled: true });
    expect(doubles.bindCanvasToolbar).toHaveBeenCalledWith(root);
    const bindings = doubles.bindCanvasToolbar.mock.calls.length;
    const suspensions = doubles.suspendToolbar.mock.calls.length;
    const disposals = doubles.unbindToolbar.mock.calls.length;
    page.hidden = true;
    await flushVisibility();
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(1);
    expect(doubles.suspendToolbar).toHaveBeenCalledTimes(suspensions + 1);
    expect(doubles.unbindToolbar).toHaveBeenCalledTimes(disposals);
    page.hidden = false;
    await flushVisibility();
    expect(doubles.canvas.resume).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1);
    expect(doubles.bindCanvasToolbar).toHaveBeenCalledTimes(bindings);
  });

  it('does not start connectivity probes for a never-visible standalone host mount', async () => {
    const { root, page } = markup(true);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fetcher.mockResolvedValue(Response.json({ nodes: {} }));
    current = mountTopology(root);
    window.dispatchEvent(new Event('offline'));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();

    page.hidden = false;
    await resolveStyles();
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    page.hidden = true;
    await flushVisibility();
    fetcher.mockClear();
    online.mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not probe on reconnect for an active app page without its ownership claim', async () => {
    const { root, page } = markup();
    const app = document.createElement('nodel-app');
    document.body.append(app);
    app.append(page);
    page.setAttribute('active', '');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fetcher.mockResolvedValue(Response.json({ nodes: {} }));
    current = mountTopology(root);
    window.dispatchEvent(new Event('offline'));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
    expect(root.hasAttribute('inert')).toBe(true);
    expect(doubles.rendererLoading).not.toHaveBeenCalled();

    claimNodelPageActive(page, app);
    page.setAttribute('active', '');
    await resolveStyles();
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));

    clearNodelPageActive(page, app);
    page.setAttribute('active', '');
    await flushVisibility();
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(1);
    fetcher.mockClear();
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('releases reconnect probes when ownership is revoked while connectivity already hides the page', async () => {
    const { root, page } = markup();
    const app = document.createElement('nodel-app');
    document.body.append(app);
    app.append(page);
    claimNodelPageActive(page, app);
    page.setAttribute('active', '');
    fetcher.mockResolvedValue(Response.json({ nodes: {} }));
    current = mountTopology(root);
    await resolveStyles();
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    fetcher.mockClear();

    // Leave navigator.onLine true so the host's passive browser gate stays open.
    window.dispatchEvent(new Event('offline'));
    await flushVisibility();
    expect(root.hasAttribute('inert')).toBe(true);
    clearNodelPageActive(page, app);
    page.setAttribute('active', '');
    await flushVisibility();
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
    expect(doubles.canvas.resume).not.toHaveBeenCalled();
  });

  it('waits for Nodel page ownership without stopping probes owned by other components', async () => {
    const { root, page } = markup();
    const app = document.createElement('nodel-app');
    document.body.append(app);
    app.append(page);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fetcher.mockResolvedValue(Response.json({ nodes: {} }));
    const shared = subscribeConnectivity(() => {});
    try {
      current = mountTopology(root);
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
      await flushVisibility();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();

      page.setAttribute('active', '');
      await flushVisibility();
      expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();
      claimNodelPageActive(page, app);
      // The app marks pages in the same transition as claiming them.
      page.setAttribute('active', '');
      await resolveStyles();
      await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    } finally {
      shared.dispose();
    }
  });

  it('retains unfinished one-shot inventories across tab and BFCache suspension, and cancels them on pathname replacement', async () => {
    history.replaceState(null, '', '/local-host.html#Topology');
    const calls: AbortSignal[] = [];
    fetcher.mockImplementation((_request, options) => new Promise((_resolve, reject) => {
      const signal = options?.signal;
      if (!signal) { reject(new Error('Missing abort signal')); return; }
      calls.push(signal);
      signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
    }));
    const { root, page } = markup(true);
    current = mountTopology(root);
    expect(current.storagePathname).toBe('/local-host.html');
    expect(mountTopology(root)).toBe(current);
    await vi.dynamicImportSettled();
    expect(fetcher).not.toHaveBeenCalled();
    page.hidden = false;
    await resolveStyles();
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 3000 });
    page.hidden = true;
    await flushVisibility();
    expect(calls.every(signal => !signal.aborted)).toBe(true);
    current.activate();
    expect(calls).toHaveLength(2);

    page.hidden = false;
    await flushVisibility();
    current.activate();
    pageTransition('pagehide', true);
    expect(calls.every(signal => !signal.aborted)).toBe(true);
    pageTransition('pageshow', true);
    page.hidden = true;
    await flushVisibility();
    history.replaceState(null, '', '/different-host.html#Topology');
    expect(calls.every(signal => !signal.aborted)).toBe(true);
    page.hidden = false;
    await flushVisibility();
    expect(calls).toHaveLength(2);
    expect(calls.every(signal => signal.aborted)).toBe(true);
  });

  it('watches silent pathname changes only while active without the Navigation API', async () => {
    vi.stubGlobal('navigation', undefined);
    const start = vi.spyOn(window, 'setInterval');
    const stop = vi.spyOn(window, 'clearInterval');
    const watches = (): unknown[] => start.mock.calls.flatMap(([, delay], i) => {
      const id: unknown = start.mock.results[i]?.value;
      return delay === 250 ? [id] : [];
    });
    history.replaceState(null, '', '/nodes.html#Topology');
    const originalReplaceState = history.replaceState;
    const signals: AbortSignal[] = [];
    fetcher.mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      if (!init?.signal) { reject(new Error('Missing abort signal')); return; }
      const { signal } = init;
      signals.push(signal);
      signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
    }));
    const { root, page } = markup(true);
    current = mountTopology(root);
    expect(watches()).toHaveLength(0);
    page.hidden = false;
    await resolveStyles();
    await vi.waitFor(() => expect(signals).toHaveLength(2), { timeout: 3000 });
    expect(watches()).toHaveLength(1);
    page.hidden = true;
    await flushVisibility();
    expect(stop).toHaveBeenCalledWith(watches()[0]);
    expect(watches()).toHaveLength(1);
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    page.hidden = false;
    await flushVisibility();
    expect(watches()).toHaveLength(2);
    expect(stop).not.toHaveBeenCalledWith(watches()[1]);
    history.replaceState(null, '', '/different.html#Topology');
    expect(history.replaceState).toBe(originalReplaceState);
    await vi.waitFor(() => expect(signals.every(signal => signal.aborted)).toBe(true));
    expect(stop).toHaveBeenCalledWith(watches()[1]);
    expect(signals).toHaveLength(2);
    expect(root.hasAttribute('data-topology-host')).toBe(false);
  });

  it('replaces an unfinished scan after a shared outage even with navigator online, once for both outage signals', async () => {
    const { root, page } = markup();
    const owners: AbortSignal[] = [];
    let inventories = 0;
    let failNextProbe = false;
    fetcher.mockImplementation((input, init) => {
      const path = String(input);
      if (path.endsWith('/REST/nodeURLs')) { inventories += 1; return Promise.resolve(Response.json([])); }
      if (path === '/REST') {
        if (failNextProbe) { failNextProbe = false; return Promise.reject(new TypeError('Mocked same-origin outage')); }
        return Promise.resolve(Response.json({ nodes: { Owner: { name: 'Owner' } } }));
      }
      if (!path.endsWith('/REST/remote')) return Promise.resolve(Response.json({}));
      return new Promise((_resolve, reject) => {
        if (!init?.signal) { reject(new Error('Missing abort signal')); return; }
        const { signal } = init;
        owners.push(signal);
        signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
      });
    });
    current = mountTopology(root);
    await resolveStyles();
    await vi.waitFor(() => expect(owners).toHaveLength(1), { timeout: 3000 });
    page.hidden = true;
    await vi.waitFor(() => expect(owners[0]!.aborted).toBe(true));
    page.hidden = false;
    await vi.waitFor(() => expect(owners).toHaveLength(2));
    expect(inventories).toBe(1); // Ordinary tab suspension requeues only the owner.

    failNextProbe = true;
    reportConnectivityFailure('/REST', new TypeError('Request failed'));
    await vi.waitFor(() => expect(root.hasAttribute('inert')).toBe(true));
    expect(navigator.onLine).toBe(true);
    expect(owners[1]!.aborted).toBe(true);
    expect(inventories).toBe(1);
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(owners).toHaveLength(3), { timeout: 3000 });
    expect(inventories).toBe(2);
    expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.resume).toHaveBeenCalledTimes(2);
  });

  it('invalidates pending work on disposal and supports a fresh same-root mount', async () => {
    const { root } = markup();
    const stale = mountTopology(root);
    await vi.waitFor(() => expect(stylesheet()).not.toBeNull(), { timeout: 3000 });
    stale.dispose();
    current = mountTopology(root);
    expect(current).not.toBe(stale);
    await resolveStyles();
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    current.dispose();
    current.dispose();
    expect(doubles.canvas.dispose).toHaveBeenCalledTimes(1);
    expect(doubles.unbindToolbar).toHaveBeenCalledTimes(1);
    expect(root.hasAttribute('inert')).toBe(false);
  });

  it('starts inventory before CSS and nonzero sizing, and ignores all host preview switches', async () => {
    history.replaceState(null, '', '/nodes.html?source=synthetic&nodes=450&rememberedMap=off&refresh=off&health=off#Topology');
    const root = document.createElement('div');
    document.body.append(root);
    const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect());
    current = mountTopology(root);
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Loading topology…');
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith('/REST', expect.anything()));
    expect(root.querySelector('main.experiment-shell')).toBeNull();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();
    await resolveStyles();
    await vi.waitFor(() => expect(root.querySelector('main.experiment-shell')).not.toBeNull());
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();
    bounds.mockReturnValue(new DOMRect(0, 0, 900, 500));
    window.dispatchEvent(new Event('resize'));
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledWith(root.querySelector('main'), {
      hosted: true, localMode: true, healthChecksEnabled: true
    });
    expect(doubles.canvas.mountGraph).not.toHaveBeenCalled();
    expect(root.querySelector('[data-topology-host-status]')?.hasAttribute('hidden')).toBe(true);
    await vi.waitFor(() => expect(root.querySelector('[data-topology-status]')?.textContent).toBe('No nodes found'));
    expect(current.storagePathname).toBe('/nodes.html');
  });

  it('shows CSS failure on return and creates a fresh link for one explicit retry', async () => {
    const { root, page } = markup();
    current = mountTopology(root);
    await vi.waitFor(() => expect(stylesheet()).not.toBeNull());
    const first = stylesheet()!;
    page.hidden = true;
    await flushVisibility();
    first.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(first.isConnected).toBe(false));
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Loading topology…');
    page.hidden = false;
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toContain('could not be loaded'));
    const retry = [...root.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
    expect(root.querySelector('[data-topology-host-status]')?.textContent).toContain('Reload page');
    retry.click();
    retry.click();
    await resolveStyles();
    expect(stylesheet()).not.toBe(first);
    expect(stylesheet()!.href).not.toBe(first.href);
    expect(document.head.querySelectorAll('link[data-topology-stylesheet]')).toHaveLength(1);
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
  });

  it('rejects a loaded link without the computed marker even with nonzero bounds, then retries', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 1, 1));
    current = mountTopology(root);
    await vi.waitFor(() => expect(stylesheet()).not.toBeNull(), { timeout: 3000 });
    const first = stylesheet()!;
    first.dispatchEvent(new Event('load'));
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toContain('could not be loaded'));
    expect(first.isConnected).toBe(false);
    expect(root.querySelector('.experiment-shell')).toBeNull();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();

    const retry = [...root.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
    retry.click();
    await resolveStyles();
    expect(new URL(stylesheet()!.href).searchParams.get('topology-style-retry')).toMatch(/^\d+$/);
    expect(stylesheet()!.href).not.toBe(first.href);
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
  });

  it('disposes a renderer that fails during async startup and retries without another stylesheet', async () => {
    const { root } = markup();
    doubles.canvas.bindDiagnostics.mockImplementationOnce(() => { throw new Error('renderer failed'); });
    current = mountTopology(root);
    await resolveStyles();
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toContain('could not be loaded'));
    expect(doubles.canvas.dispose).toHaveBeenCalledTimes(1);
    expect(doubles.unbindToolbar).toHaveBeenCalledTimes(1);
    const link = stylesheet();
    const retry = [...root.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
    retry.click();
    await vi.waitFor(() => expect(doubles.canvas.createRememberedLocalRenderer).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledTimes(2);
    expect(stylesheet()).toBe(link);
  });

  it('binds backups to this root and pathname and rejects use after navigation to a different pathname', async () => {
    history.replaceState(null, '', '/backup-host.html?rememberedMap=off');
    fetcher.mockImplementation(async url => Response.json(String(url) === '/REST' ? { nodes: {} } : []));
    const { root } = markup();
    current = mountTopology(root);
    await resolveStyles();
    await vi.waitFor(() => expect(doubles.bindLayoutBackup).toHaveBeenCalledTimes(1));
    const [controller, boundRoot] = doubles.bindLayoutBackup.mock.calls[0]!;
    expect(boundRoot).toBe(root);
    expect(controller.sourcePage).toBe('/backup-host.html');
    expect(controller.currentViewAvailable?.()).toBe(true);
    history.replaceState(null, '', '/topology-canvas.html?source=local');
    expect(controller.currentViewAvailable?.()).toBe(false);
    expect(controller.snapshot()).toMatchObject({ revision: -1, durable: false });
    expect(doubles.localView.backup.snapshot).not.toHaveBeenCalled();
    await expect(controller.apply(0, { cards: new Map() })).resolves.toEqual({ status: 'obsolete' });
    current.activate();
    expect(doubles.unbindBackup).toHaveBeenCalledTimes(1);
  });

  it.each(['', '?nodes=50', '?source=synthetic&nodes=50'])('standalone defaults safely for %s and retains the same view on BFCache', async query => {
    history.replaceState(null, '', `/standalone.html${query}`);
    const { root } = markup();
    await import('../src/experiments/konva-canvas/preview-entry');
    await vi.waitFor(() => expect(doubles.canvas.mountGraph).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledWith(root, { localMode: false, hosted: false, healthChecksEnabled: true });
    expect(window.topologyStartupShell?.isRealMode).toBe(false);
    expect(document.title).toBe('Topology');
    expect(fetcher).not.toHaveBeenCalled();
    pageTransition('pagehide', true);
    pageTransition('pageshow', true);
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.resume).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.mountGraph).toHaveBeenCalledTimes(1);
    pageTransition('pagehide', false);
    expect(window.topologyStartupShell).toBeUndefined();
    expect(doubles.canvas.dispose).toHaveBeenCalledTimes(1);
  });

  it('preserves in-flight standalone discovery on BFCache without restarting its subscriptions', async () => {
    history.replaceState(null, '', '/standalone.html?source=local&rememberedMap=off');
    const signals: AbortSignal[] = [];
    fetcher.mockImplementation((_request, options) => new Promise((_resolve, reject) => {
      const signal = options?.signal;
      if (!signal) { reject(new Error('Missing abort signal')); return; }
      signals.push(signal);
      signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
    }));
    markup();
    await import('../src/experiments/konva-canvas/preview-entry');
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(window.topologyStartupShell?.isRealMode).toBe(true);
    pageTransition('pagehide', true);
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    pageTransition('pageshow', true);
    expect(doubles.canvas.resume).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(2);
    pageTransition('pagehide', false);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTopology, type TopologyMount } from '../src/experiments/konva-canvas/topology-host';
import type { PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';
import { subscribeConnectivity } from '../src/data/connectivity';
import { claimNodelPageActive, clearNodelPageActive } from '../src/data/visibility-scope';

const doubles = vi.hoisted(() => {
  const localView = {
    renderer: { connected: () => false, mount: () => true, patch: () => {} },
    progress: () => {}, dispose: () => {}, painted: () => {},
    backup: { snapshot: vi.fn(() => ({ layout: { cards: new Map() }, revision: 0, durable: false })), apply: async () => ({ status: 'obsolete' }) }
  };
  const canvas = {
    bindDiagnostics: vi.fn(), inspectFault: vi.fn(), ownerInView: vi.fn(() => false),
    setNodeDestinations: vi.fn(),
    replayAfterLayout: vi.fn(() => false),
    mountSynthetic: vi.fn(() => true), createLocalRenderer: vi.fn(async () => localView), createRememberedLocalRenderer: vi.fn(),
    suspend: vi.fn(), resume: vi.fn(), dispose: vi.fn()
  };
  return {
    canvas, localView, createCanvasRenderer: vi.fn(() => canvas), rendererLoading: vi.fn(), rendererGate: undefined as Promise<void> | undefined,
    coordinatorLoading: vi.fn(), coordinatorGate: undefined as Promise<void> | undefined,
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
vi.mock(import('../src/experiments/konva-canvas/preview-coordinator'), async load => {
  doubles.coordinatorLoading();
  await doubles.coordinatorGate;
  return load();
});

const flushVisibility = async () => { await Promise.resolve(); await Promise.resolve(); };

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

describe('phase 5 topology lifecycle ownership', () => {
  let current: TopologyMount | undefined;
  const fetcher = vi.fn<typeof fetch>();

  beforeEach(() => {
    document.body.replaceChildren();
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetcher);
    history.replaceState(null, '', '/isolated-host.html');
  });

  afterEach(() => {
    current?.dispose();
    current = undefined;
    pageTransition('pagehide', false);
    doubles.rendererGate = undefined;
    doubles.coordinatorGate = undefined;
    fetcher.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads nothing on an inactive page and does not construct a canvas after navigation away mid-import', async () => {
    const { root, page } = markup(true);
    let release!: () => void;
    doubles.rendererGate = new Promise(resolve => { release = resolve; });
    current = mountTopology(root, { source: 'synthetic' });
    await flushVisibility();
    expect(doubles.rendererLoading).not.toHaveBeenCalled();
    expect(root.hasAttribute('inert')).toBe(true);
    page.hidden = false;
    await vi.waitFor(() => expect(doubles.rendererLoading).toHaveBeenCalledTimes(1));
    page.hidden = true;
    await flushVisibility();
    release();
    await flushVisibility();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();
    expect(window.topologyStartupShell).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();

    page.hidden = false;
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledWith(root, { localMode: false, hosted: true, healthChecksEnabled: true });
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
    expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1);
    expect(doubles.bindCanvasToolbar).toHaveBeenCalledTimes(bindings);
  });

  it('does not start connectivity probes for a never-visible standalone host mount', async () => {
    const { root, page } = markup(true);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fetcher.mockResolvedValue(Response.json({ nodes: {} }));
    current = mountTopology(root, { source: 'synthetic' });
    window.dispatchEvent(new Event('offline'));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
    expect(doubles.createCanvasRenderer).not.toHaveBeenCalled();

    page.hidden = false;
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));
    page.hidden = true;
    await flushVisibility();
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
    current = mountTopology(root, { source: 'synthetic' });
    window.dispatchEvent(new Event('offline'));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await flushVisibility();
    expect(fetcher).not.toHaveBeenCalled();
    expect(root.hasAttribute('inert')).toBe(true);
    expect(doubles.rendererLoading).not.toHaveBeenCalled();

    claimNodelPageActive(page, app);
    page.setAttribute('active', '');
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));

    clearNodelPageActive(page, app);
    page.setAttribute('active', '');
    await flushVisibility();
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(1);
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
    current = mountTopology(root, { source: 'synthetic' });
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));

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
      current = mountTopology(root, { source: 'synthetic' });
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
      await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));
    } finally {
      shared.dispose();
    }
  });

  it('aborts unfinished local discovery on suspension, and starts only one new run for the same path', async () => {
    history.replaceState(null, '', '/local-host.html?rememberedMap=off');
    let release!: () => void;
    doubles.coordinatorGate = new Promise(resolve => { release = resolve; });
    const calls: AbortSignal[] = [];
    fetcher.mockImplementation((_request, options) => new Promise((_resolve, reject) => {
      const signal = options?.signal;
      if (!signal) { reject(new Error('Missing abort signal')); return; }
      calls.push(signal);
      signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
    }));
    const { root, page } = markup();
    current = mountTopology(root);
    expect(current.storagePathname).toBe('/local-host.html');
    expect(mountTopology(root)).toBe(current);
    await vi.waitFor(() => expect(doubles.coordinatorLoading).toHaveBeenCalledTimes(1));
    page.hidden = true;
    await flushVisibility();
    release();
    // Let the real discovery imports finish while hidden before checking for fetches.
    await vi.dynamicImportSettled();
    expect(fetcher).not.toHaveBeenCalled();
    page.hidden = false;
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    page.hidden = true;
    await flushVisibility();
    expect(calls.every(signal => signal.aborted)).toBe(true);
    current.activate();
    expect(calls).toHaveLength(2);

    page.hidden = false;
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    current.activate();
    expect(calls.slice(2).every(signal => !signal.aborted)).toBe(true);
    page.hidden = true;
    await flushVisibility();
    history.replaceState(null, '', '/different-host.html');
    page.hidden = false;
    await flushVisibility();
    current.activate();
    expect(root.hasAttribute('inert')).toBe(true);
    expect(calls).toHaveLength(4);
  });

  it('invalidates pending work on disposal and supports a fresh same-root mount', async () => {
    const { root } = markup();
    const stale = mountTopology(root, { source: 'synthetic' });
    stale.dispose();
    current = mountTopology(root, { source: 'synthetic' });
    expect(current).not.toBe(stale);
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));
    current.dispose();
    current.dispose();
    expect(doubles.canvas.dispose).toHaveBeenCalledTimes(1);
    expect(doubles.unbindToolbar).toHaveBeenCalledTimes(1);
    expect(root.hasAttribute('inert')).toBe(false);
  });

  it('binds backups to this root and pathname and rejects use after navigation to a different pathname', async () => {
    history.replaceState(null, '', '/backup-host.html?rememberedMap=off');
    fetcher.mockImplementation(async url => Response.json(String(url) === '/REST' ? { nodes: {} } : []));
    const { root } = markup();
    current = mountTopology(root);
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
    await vi.waitFor(() => expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1));
    expect(doubles.createCanvasRenderer).toHaveBeenCalledWith(root, { localMode: false, hosted: false, healthChecksEnabled: true });
    expect(window.topologyStartupShell?.isRealMode).toBe(false);
    expect(document.title).toBe('Topology');
    expect(fetcher).not.toHaveBeenCalled();
    pageTransition('pagehide', true);
    pageTransition('pageshow', true);
    expect(doubles.canvas.suspend).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.resume).toHaveBeenCalledTimes(1);
    expect(doubles.canvas.mountSynthetic).toHaveBeenCalledTimes(1);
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

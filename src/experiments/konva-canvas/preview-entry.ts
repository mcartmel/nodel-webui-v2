import { createPreviewSession, type TopologySource } from './preview-session';
import { createTopologyStartupShell, previewWaitMs } from './startup-shell';
import { createFixture, FIXTURE_NODE_COUNTS, type FixtureNodeCount } from './demo';
import type * as rendererModule from './main';

type Canvas = ReturnType<typeof rendererModule.createCanvasRenderer>;

/** Standalone is fail-safe: never guess that the page is on a configured Nodel runtime. */
function standaloneSource(url: URL): TopologySource {
  return url.searchParams.get('source') === 'local' ? 'local' : 'synthetic';
}

const root = document.querySelector<HTMLElement>('main.experiment-shell');
if (root) {
  const url = new URL(window.location.href);
  const localMode = standaloneSource(url) === 'local';
  const requestedNodeCount = Number(url.searchParams.get('nodes'));
  const nodeCount: FixtureNodeCount = FIXTURE_NODE_COUNTS.includes(requestedNodeCount as FixtureNodeCount) ? requestedNodeCount as FixtureNodeCount : 9;
  const fixture = localMode ? undefined : createFixture(nodeCount);
  const env = (import.meta as ImportMeta & { env: { MODE: string; VITE_KONVA_PREVIEW_MS?: string } }).env;
  const lifetime = new AbortController();
  const listeners = { signal: lifetime.signal };
  const html = document.documentElement;
  let retained = false;
  let offline = false;
  const visible = () => !offline && !retained && !lifetime.signal.aborted && root.isConnected && !document.hidden &&
    url.pathname === window.location.pathname && window.navigator.onLine !== false;

  document.title = 'Topology';
  html.dataset.topologyRealMode = String(localMode);
  if (localMode) delete html.dataset.topologyShellHidden;
  const shell = createTopologyStartupShell(root, window,
    Number(html.dataset.topologyNavigationStarted) || window.performance.timeOrigin,
    previewWaitMs(env.MODE, env.VITE_KONVA_PREVIEW_MS), { localMode, standalone: true, suspended: !visible() });
  window.topologyStartupShell = shell;
  const session = createPreviewSession(root, shell, { url, hosted: false, visible,
    ...(fixture ? { synthetic: (canvas: Canvas, current: () => boolean) =>
      canvas.mountGraph(fixture.nodes, fixture.edges, current) } : {}) });

  let running = false; // The session starts paused, even if the shell is visible.
  const sync = () => {
    const next = visible();
    if (next === running) return;
    running = next;
    // Keep the session and its edits, even if the scan needs new inventory.
    if (running) session.resume();
    else session.suspend();
  };
  document.addEventListener('visibilitychange', sync, listeners);
  window.addEventListener('online', () => { offline = false; sync(); }, listeners);
  window.addEventListener('offline', () => {
    // A hidden or BFCache-retained session is already suspended, but its
    // outstanding inventory and owner capabilities still need revoking.
    offline = true;
    session.offline();
    sync();
  }, listeners);
  window.addEventListener('pagehide', event => {
    retained = true;
    sync();
    if (!event.persisted) {
      lifetime.abort();
      session.dispose();
      if (window.topologyStartupShell === shell) delete window.topologyStartupShell;
    }
  }, listeners);
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    retained = false;
    sync();
  }, listeners);

  sync();
}

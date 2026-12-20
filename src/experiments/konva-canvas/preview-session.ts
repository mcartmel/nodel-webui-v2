import type * as rendererModule from './main';
import type * as toolbarModule from './canvas-toolbar';
import type * as backupModule from './layout-backup-binding';
import type { PortableLayoutControlHost } from './portable-layout-controls';
import type { PreviewCallbacks, RememberedPreviewCallbacks, startLocalPreview, startRememberedLocalPreview } from './preview-coordinator';
import type { RememberedOwnerEvidence } from './remembered-map-evidence';
import type { startRememberedRead } from './remembered-map-adapter';
import type { RememberedViewState } from './remembered-view-state';
import type { TopologyStartupShell } from './startup-shell';
import { createDiscoveryPanel } from './discovery-panel';

export type TopologySource = 'local' | 'synthetic';

type Canvas = ReturnType<typeof rendererModule.createCanvasRenderer>;
type LiveRun = ReturnType<typeof startLocalPreview>;
type RememberedRun = ReturnType<typeof startRememberedLocalPreview>;
type View = Awaited<ReturnType<Canvas['createLocalRenderer']>> | ReturnType<Canvas['createRememberedLocalRenderer']>;

/** One canvas/storage generation. The adapter owns visibility and decides whether to retain it. */
export function createPreviewSession(root: HTMLElement, shell: TopologyStartupShell, options: {
  url: URL;
  hosted: boolean;
  visible(): boolean;
}) {
  const win = root.ownerDocument.defaultView!;
  const { url, hosted } = options;
  // No host/standalone alias and no cross-path fallback. Transfer is explicit via v2 backups.
  const storagePathname = url.pathname;
  const localMode = shell.isRealMode;
  const remembered = localMode && url.searchParams.get('rememberedMap') !== 'off';
  const generation = shell.generation;
  root.dataset.topologyRealMode = String(localMode);
  const summary = root.querySelector<HTMLElement>('[data-fixture-summary]');
  const coverage = root.querySelector<HTMLElement>('[data-inventory-scope]');
  const discoveryToggle = root.querySelector<HTMLButtonElement>('[data-discovery-toggle]');
  const failure = root.querySelector<HTMLElement>('.canvas-failure');
  const ownerEvidence = new Map<string, RememberedOwnerEvidence>();
  let transferred = false;
  let paused = true;
  let retired = false;
  let loaded = false;
  let settled = false;
  let visibilityEpoch = 0;
  let initialRead: ReturnType<typeof startRememberedRead>;
  let state: RememberedViewState | undefined;
  let preview: LiveRun | RememberedRun | undefined;
  let canvas: Canvas | undefined;
  let destinations: ReadonlyMap<string, string> | undefined;
  let view: View | undefined;
  let attached = false;
  let creatingView = false;
  let pendingFailure = false;
  let unbindToolbar: (() => void) | undefined;
  let unbindBackup: (() => void) | undefined;
  let discovery: (() => void) | undefined;
  let renderers: typeof rendererModule | undefined;
  let toolbar: typeof toolbarModule | undefined;
  let backup: typeof backupModule | undefined;

  const current = () => !retired && shell.generation === generation && win.location.pathname === storagePathname;
  const active = () => current() && !paused && options.visible();
  const details = localMode && discoveryToggle
    ? createDiscoveryPanel(root, key => active() && !!canvas?.locateDiscoveryNode(key)) : undefined;

  function releaseResources() {
    destinations = undefined;
    details?.dispose();
    if (discoveryToggle) discoveryToggle.hidden = true;
    initialRead?.cancel();
    preview?.cancel();
    unbindBackup?.();
    unbindToolbar?.();
    canvas?.dispose();
    state?.dispose();
    ownerEvidence.clear();
    initialRead = state = preview = canvas = view = unbindBackup = unbindToolbar = undefined;
  }

  function fail() {
    if (!current()) return;
    // A failed import may settle while the browser/tab is suspended. Defer UI feedback.
    if (!active()) { pendingFailure = true; return; }
    retired = true;
    releaseResources();
    shell.setRendererError();
    if (failure) {
      failure.classList.remove('is-visually-hidden');
      failure.textContent = localMode ? 'Local topology canvas could not be rendered.' : 'Canvas rendering is unavailable in this browser.';
      failure.hidden = false;
    }
  }
  const callbacks: RememberedPreviewCallbacks = {
    progress(graph, batch) {
      if (!active()) return;
      // Attachment can replay counts without transport evidence. Keep the
      // live, revocable view for this scan rather than copying its addresses.
      if (batch.uiDestinations) {
        destinations = batch.uiDestinations;
        canvas?.setNodeDestinations(destinations);
      }
      if (attached) view?.progress(graph, batch);
      else shell.update({ discovered: graph.nodes.size, shown: 0, inspected: batch.counts.read + batch.counts.partial,
        state: shell.releaseReason ? 'waiting' : 'discovering' });
      // The graph patch and progress can both be deferred by a layout save.
      // Publish diagnostics behind those patches, including the last batch.
      const updateDetails = () => {
        if (!current()) return;
        details?.update(graph, batch);
        details?.updateHistoryWarnings(state?.incompleteHistoryWarnings ?? []);
        if (discoveryToggle) discoveryToggle.hidden = false;
      };
      if (!canvas?.replayAfterLayout(updateDetails)) updateDetails();
    },
    painted(source) { if (active() && shell.painted(generation, source)) view?.painted(); },
    settled(empty, liveOutcome) {
      if (!active()) return;
      settled = true;
      const settleDetails = () => { if (current()) details?.settle(); };
      if (!canvas?.replayAfterLayout(settleDetails)) settleDetails();
      shell.settled({ emptyConfirmed: empty === 'confirmed', failed: empty === 'unavailable', incomplete: empty === 'incomplete', liveOutcome });
    },
    failed: fail
  };

  function bindBackup() {
    if (!active() || !backup || !attached || !view || unbindBackup) return;
    const controller: Omit<PortableLayoutControlHost, 'sourcePage'> = view.backup;
    const epoch = visibilityEpoch;
    const lifetime = new AbortController();
    const usable = () => active() && epoch === visibilityEpoch && !lifetime.signal.aborted;
    try {
      const unbind = backup.bindLayoutBackup({
        ...controller, sourcePage: storagePathname,
        currentViewAvailable: () => usable() && (controller.currentViewAvailable?.() ?? true),
        snapshot() {
          return usable() ? controller.snapshot() : { layout: { cards: new Map() }, revision: -1, durable: false };
        },
        apply: (revision, layout, evidence) => usable() ? controller.apply(revision, layout, evidence) : Promise.resolve({ status: 'obsolete' }),
        ...(controller.exportLayout ? { async exportLayout() {
          if (!usable()) return;
          const { readExistingRememberedLayout } = await import('./remembered-map-store');
          if (!usable()) return;
          const layout = await readExistingRememberedLayout(storagePathname, lifetime.signal);
          return usable() ? layout : undefined;
        } } : {})
      }, root);
      unbindBackup = () => { lifetime.abort(); unbind(); };
    } catch {
      lifetime.abort();
      backup = undefined; // Backup controls must not interrupt topology rendering.
    }
  }

  function attach() {
    if (!active() || !preview || !view || attached) return;
    attached = true;
    if ('scan' in preview && 'mountLive' in view.renderer) preview.attach(view.renderer);
    else if (!('scan' in preview) && 'mount' in view.renderer) preview.attach(view.renderer);
    else { fail(); return; }
    bindBackup();
  }

  function advance() {
    if (!active()) return;
    if (pendingFailure) { fail(); return; }
    if (!loaded) {
      loaded = true;
      if (failure) failure.hidden = true;
      if (coverage) coverage.hidden = !localMode;
      if (summary) summary.textContent = localMode ? 'Loading local configuration…' : '';

      if (localMode) {
        // Queue small discovery and storage chunks first; their I/O need not wait on Konva.
        const coordinator = import('./preview-coordinator');
        const limiter = import('./enrichment-limiter');
        if (remembered) {
          const adapter = import('./remembered-map-adapter').then(module => {
            if (active()) initialRead = module.startRememberedRead(storagePathname);
          });
          void Promise.all([coordinator, limiter, import('./remembered-view-state'), import('./remembered-map-evidence'), adapter])
            .then(([api, budget, storage, evidence]) => {
              discovery = () => {
                const viewState = state = new storage.RememberedViewState();
                preview = api.startRememberedLocalPreview(shell, callbacks, {
                  limiter: budget.getPageEnrichmentLimiter(win), readCache: signal => viewState.read(signal, initialRead?.adapter),
                  accepted(_graph, batch) {
                    if (!active() || transferred) return;
                    for (const result of batch.results) {
                      const owner = evidence.rememberedOwnerEvidence(result);
                      ownerEvidence.set(result.owner.key, owner);
                      for (const warning of owner.warnings ?? []) viewState.warn(warning);
                    }
                    for (const warning of evidence.rememberedScanWarnings(batch)) viewState.warn(warning);
                    details?.updateHistoryWarnings(viewState.incompleteHistoryWarnings);
                  }
                });
              };
              advance();
            }).catch(fail);
        } else {
          void Promise.all([coordinator, limiter]).then(([api, budget]) => {
            discovery = () => {
              const liveCallbacks: PreviewCallbacks = { ...callbacks, painted: () => callbacks.painted('live'),
                settled: empty => callbacks.settled(empty, empty === 'confirmed' ? 'confirmed-empty' : empty === 'unavailable' ? 'unavailable'
                  : empty === 'incomplete' ? 'incomplete' : 'settled') };
              preview = api.startLocalPreview(shell, liveCallbacks, { limiter: budget.getPageEnrichmentLimiter(win) });
            };
            advance();
          }).catch(fail);
        }
        void import('./layout-backup-binding').then(module => { backup = module; bindBackup(); }).catch(() => { /* Backup is optional. */ });
      }
      void import('./main').then(module => { renderers = module; advance(); }).catch(fail);
      void import('./canvas-toolbar').then(module => { toolbar = module; advance(); }).catch(fail);
    }

    if (!preview && discovery) discovery();
    if (toolbar && !unbindToolbar) unbindToolbar = toolbar.bindCanvasToolbar(root);
    // Toolbar binding can change the toolbar's intrinsic layout. Let that
    // synchronous DOM setup finish before the renderer measures its first
    // drawable viewport and chooses the initial camera fit.
    if (!canvas && renderers && toolbar && (!localMode || preview)) {
      canvas = renderers.createCanvasRenderer(root, { localMode, hosted });
      if (destinations) canvas.setNodeDestinations(destinations);
      if (!localMode) {
        if (!canvas.mountSynthetic(current)) fail();
        else settled = true;
        return;
      }
    }
    if (canvas && preview && !creatingView) {
      creatingView = true;
      if ('scan' in preview && state) {
        view = canvas.createRememberedLocalRenderer(shell, state, preview.scan, () => {
          transferred = true;
          const received = [...ownerEvidence.values()];
          ownerEvidence.clear();
          return received;
        });
      } else {
        void canvas.createLocalRenderer(shell).then(next => {
          if (!current()) { next.dispose(); return; }
          view = next;
          attach();
        }).catch(fail);
      }
    }
    attach();
    bindBackup();
  }

  return {
    get settled() { return settled && !state?.loading; },
    resume() {
      if (!paused || !current() || !options.visible()) return;
      paused = false;
      shell.resume();
      canvas?.resume();
      preview?.resume();
      try { advance(); } catch { fail(); }
    },
    suspend() {
      if (paused) return;
      paused = true;
      visibilityEpoch += 1;
      details?.close();
      canvas?.suspend();
      preview?.freeze();
      shell.suspend();
      unbindBackup?.();
      unbindBackup = undefined;
    },
    dispose() {
      retired = true;
      shell.dispose();
      releaseResources();
    }
  };
}

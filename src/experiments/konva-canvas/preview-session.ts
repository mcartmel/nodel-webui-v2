import type * as rendererModule from './main';
import type * as toolbarModule from './canvas-toolbar';
import type * as backupModule from './layout-backup-binding';
import type { PortableLayoutControlHost } from './portable-layout-controls';
import type { PreviewCallbacks, RememberedPreviewCallbacks, startLocalPreview, startRememberedLocalPreview } from './preview-coordinator';
import type { RememberedOwnerEvidence } from './remembered-map-evidence';
import type { startRememberedRead } from './remembered-map-adapter';
import type { RememberedViewState } from './remembered-view-state';
import type { TopologyStartupShell } from './startup-shell';
import type { LocalGraph } from './local-graph';
import type * as refreshModule from './topology-refresh';
import { subscribeBindingInvalidations } from '../../data/binding-invalidation';
import { createDiscoveryPanel } from './discovery-panel';
import { sceneCountsEvent, type SceneCounts } from './scene-counts';

export type TopologySource = 'local' | 'synthetic';

type Canvas = ReturnType<typeof rendererModule.createCanvasRenderer>;
type LiveRun = ReturnType<typeof startLocalPreview>;
type RememberedRun = ReturnType<typeof startRememberedLocalPreview>;
type View = Awaited<ReturnType<Canvas['createLocalRenderer']>> | ReturnType<Canvas['createRememberedLocalRenderer']>;
const startupBindingChanges = new WeakMap<Document, AbortController>();

/** One canvas/storage generation. The adapter owns visibility and decides whether to retain it. */
export function createPreviewSession(root: HTMLElement, shell: TopologyStartupShell, options: {
  url: URL;
  hosted: boolean;
  visible(): boolean;
  renderable?(): boolean;
  failed?(): void;
  synthetic?: ((canvas: Canvas, current: () => boolean) => boolean) | undefined;
}) {
  const win = root.ownerDocument.defaultView!;
  const { url, hosted } = options;
  // No host/standalone alias and no cross-path fallback. Transfer is explicit via v2 backups.
  const storagePathname = url.pathname;
  const localMode = shell.isRealMode;
  const remembered = localMode && (hosted || url.searchParams.get('rememberedMap') !== 'off');
  const rolling = hosted || url.searchParams.get('refresh') !== 'off';
  const healthEnabled = rolling && (hosted || url.searchParams.get('health') !== 'off');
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
  let disposed = false;
  let loaded = false;
  let settled = false;
  let startingRefresh = false;
  let startupEpoch = 0;
  let visibilityEpoch = 0;
  let initialRead: ReturnType<typeof startRememberedRead>;
  let state: RememberedViewState | undefined;
  let publishedHistoryWarnings = 0;
  let preview: LiveRun | RememberedRun | undefined;
  let canvas: Canvas | undefined;
  let destinations: ReadonlyMap<string, string> | undefined;
  let view: View | undefined;
  let attached = false;
  let creatingView = false;
  let drawable = false;
  let toolbarBinding: ReturnType<typeof toolbarModule.bindCanvasToolbar> | undefined;
  let unbindBackup: (() => void) | undefined;
  let discovery: (() => void) | undefined;
  let unsubscribeSummary: (() => void) | undefined;
  let refresh: refreshModule.TopologyRefresh | undefined;
  let scene: LocalGraph | undefined;
  let renderers: typeof rendererModule | undefined;
  let toolbar: typeof toolbarModule | undefined;
  let backup: typeof backupModule | undefined;

  const current = () => !retired && shell.generation === generation && win.location.pathname === storagePathname;
  const active = () => current() && !paused && options.visible();
  const renderable = () => active() && (options.renderable?.() ?? true);
  // Inventory/cache completion can race observers. Gate the coordinator's
  // mount latch synchronously, and retry presentation on a usable viewport.
  const latch = options.renderable ? {
    get releaseReason() { return renderable() ? shell.releaseReason : undefined; },
    release: (reason: Parameters<TopologyStartupShell['release']>[0]) => shell.release(reason),
    onRelease: (callback: () => void) => shell.onRelease(callback)
  } : shell;
  // Listen before the first startup import/read. No inventory is needed to
  // distrust absence after a save; this hint does not authorize another read.
  const bindingChanges = remembered && !rolling ? observeStartupBindingChanges() : undefined;
  const inView = (key: string) => canvas?.ownerInView(key) ?? false;
  const details = localMode && discoveryToggle
    ? createDiscoveryPanel(root, key => active() && !!canvas?.locateDiscoveryNode(key), {
      refreshEnabled: rolling,
      healthEnabled
    }) : undefined;
  if (details) unsubscribeSummary = details.subscribeSummary(summary => {
    if (current()) shell.setDiscoverySummary(summary);
  });
  const onSceneCounts = (event: Event) => {
    const detail = (event as CustomEvent<SceneCounts | undefined>).detail;
    if (!detail) { details?.updateScene(undefined); return; }
    if (typeof detail.nodes?.total === 'number' && typeof detail.connections?.total === 'number') details?.updateScene(detail);
  };
  root.addEventListener(sceneCountsEvent, onSceneCounts);

  function observeStartupBindingChanges() {
    // A renderer remount is not a page reload. Retain the revocation for this document.
    const doc = root.ownerDocument;
    const changes = startupBindingChanges.get(doc) ?? new AbortController();
    startupBindingChanges.set(doc, changes);
    const stop = changes.signal.aborted ? undefined : subscribeBindingInvalidations(win, () => {
      if (current()) changes.abort();
    });
    return { signal: changes.signal, stop };
  }

  function releaseResources() {
    root.removeEventListener(sceneCountsEvent, onSceneCounts);
    destinations = undefined;
    if (discoveryToggle) discoveryToggle.hidden = true;
    // A partial renderer setup must not prevent other leases from being
    // revoked, or prevent the host's failure UI from replacing it.
    const cleanup = [() => initialRead?.cancel(), () => preview?.cancel(), () => refresh?.dispose(),
      () => bindingChanges?.stop?.(), () => details?.dispose(), () => unsubscribeSummary?.(),
      () => unbindBackup?.(), () => toolbarBinding?.dispose(), () => canvas?.dispose(), () => state?.dispose()];
    for (const release of cleanup) {
      try { release(); } catch { /* Continue disposing the remaining owned resources. */ }
    }
    unsubscribeSummary = undefined;
    refresh = undefined;
    ownerEvidence.clear();
    initialRead = state = preview = canvas = view = unbindBackup = toolbarBinding = undefined;
  }

  function showRendererError() {
    shell.setRendererError();
    if (failure) {
      failure.classList.remove('is-visually-hidden');
      failure.textContent = localMode ? 'Local topology canvas could not be rendered.' : 'Canvas rendering is unavailable in this browser.';
      failure.hidden = false;
    }
  }

  function fail() {
    if (!current()) return;
    const wasActive = active();
    retired = true;
    releaseResources();
    if (options.failed) options.failed();
    else {
      shell.dispose();
      // Standalone keeps its existing inline error, without publishing it
      // while its page is suspended.
      if (wasActive) showRendererError();
    }
  }
  function startRefreshAfterLayout() {
    if (!refresh || !attached || !settled || startingRefresh || !active()) return;
    startingRefresh = true;
    const start = () => {
      startingRefresh = false;
      if (active()) refresh?.started();
    };
    // Startup patch/catchUp can be queued behind a layout write. Attach and
    // scheduler completion are not themselves an applied scene publication.
    if (!canvas?.replayAfterLayout(start)) start();
  }

  const callbacks: RememberedPreviewCallbacks = {
    awaitStartupReplacement: true,
    startupLocals: snapshot => refresh?.startupLocals(snapshot),
    acceptStartupOwner: key => refresh?.acceptStartupOwner(key) ?? true,
    progress(graph, batch, discoveryScope) {
      if (!active()) return;
      const epoch = startupEpoch;
      scene = graph;
      if (batch.uiDestinations || batch.localSnapshot || batch.discoveries.length || batch.results.length) refresh?.initial(batch);
      // Attachment can replay counts without transport evidence. Keep the
      // live, revocable view for this scan rather than copying its addresses.
      if (batch.uiDestinations) {
        destinations = batch.uiDestinations;
        canvas?.setNodeDestinations(destinations);
      }
      // The graph patch and progress can both be deferred by a layout save.
      // Do not replay the cancelled pass's summary/diagnostics alongside a
      // rejected patch after reconnecting. Visibility alone retains the epoch.
      const updateDetails = () => {
        if (!active() || epoch !== startupEpoch) return;
        if (attached) view?.progress(graph, batch);
        else shell.update({ discovered: graph.nodes.size, shown: 0, inspected: batch.counts.read + batch.counts.partial,
          pending: batch.counts.pending, queue: batch.counts, inventory: batch.inventory,
          state: shell.releaseReason ? 'waiting' : 'discovering' });
        if (discoveryScope) {
          // The issue snapshot is cumulative: a growing membership can reset the panel's delta cache.
          details?.update(graph, { ...batch, results: discoveryScope.issues }, discoveryScope.members, discoveryScope.outcomes, discoveryScope.localMembers);
        } else details?.update(graph, batch);
        publishHistoryWarnings();
        if (discoveryToggle) discoveryToggle.hidden = false;
      };
      if (!canvas?.replayAfterLayout(updateDetails)) updateDetails();
    },
    painted(source) { if (active() && shell.painted(generation, source)) view?.painted(); },
    settled(empty, liveOutcome) {
      if (!active()) return;
      settled = true;
      // Empty discovery can settle before the live renderer chunk loads. Keep
      // manual intent in the initial queue until patch() has a consumer.
      startRefreshAfterLayout();
      const settleDetails = () => { if (active()) details?.settle(); };
      if (!canvas?.replayAfterLayout(settleDetails)) settleDetails();
      shell.settled({ emptyConfirmed: empty === 'confirmed', failed: empty === 'unavailable', incomplete: empty === 'incomplete', liveOutcome });
    },
    failed: fail
  };

  function publishHistoryWarnings() {
    if (!details || !state || !active()) return;
    const warnings = state.incompleteHistoryWarnings;
    // The remembered state only adds new reasons during a session.
    if (warnings.length <= publishedHistoryWarnings) return;
    publishedHistoryWarnings = warnings.length;
    details.updateHistoryWarnings(warnings);
  }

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
    if (!renderable() || !preview || !view || attached) return;
    attached = true;
    if ('scan' in preview && 'mountLive' in view.renderer) preview.attach(view.renderer);
    else if (!('scan' in preview) && 'mount' in view.renderer) preview.attach(view.renderer);
    else { fail(); return; }
    startRefreshAfterLayout();
    bindBackup();
  }

  function createRefresh(module: typeof refreshModule | undefined) {
    if (!module || typeof win.fetch !== 'function') return;
    refresh = new module.TopologyRefresh(win, storagePathname, remembered, healthEnabled, {
      active, inView,
      accepted: result => !!scene && module.acceptedByScene(scene, result),
      addresses: value => { destinations = value; canvas?.setNodeDestinations(value); },
      publish(batch, isCurrent, applied) {
        if (!scene || !view || !active()) return;
        // RememberedProjection records history warnings when the patch
        // actually applies. A rolling summary can precede a deferred patch.
        view.renderer.patch(batch, { graph: scene, isCurrent, applied() {
          applied();
          publishHistoryWarnings();
        } });
      },
      summary(batch, members) {
        if (!scene || !active()) return;
        details?.update(scene, batch, members, refresh?.presentationOutcomes, refresh?.presentationLocalMembers);
        const { inventory, counts } = batch;
        if (batch.finish) {
          details?.settle();
          // Attachment installs a renderer but does not mean a stage
          // was painted. Update the empty shell after outage recovery.
          if (members.size === 0) {
            const failed = inventory.state === 'failed' && inventory.local === 'unknown';
            shell.settled({
              emptyConfirmed: inventory.local === 'known' && inventory.state === 'complete',
              failed,
              incomplete: !failed && (inventory.local !== 'known' || inventory.state !== 'complete' ||
                counts.unsuccessful > 0 || counts.partial > 0 || counts.pending > 0)
            });
          }
        }
        if (inventory.state !== 'failed' && inventory.local !== 'unknown') shell.setAdmittedCount(members.size);
      }
    });
  }

  function queueDiscovery(module: typeof refreshModule | undefined, start: () => void) {
    if (!current()) return;
    discovery = () => {
      createRefresh(module);
      start();
      if (refresh) details?.bindDiagnostics(refresh, (key, sample) => active() && !!canvas?.inspectFault(key, sample));
    };
    advance();
  }

  function advance() {
    if (!active()) return;
    if (!loaded) {
      loaded = true;
      if (failure) failure.hidden = true;
      if (coverage) coverage.hidden = !localMode;
      if (summary) summary.textContent = localMode ? 'Loading local configuration…' : '';

      if (localMode) {
        // Queue small discovery and storage chunks first; their I/O need not wait on Konva.
        const coordinator = import('./preview-coordinator');
        const refreshImport = rolling ? import('./topology-refresh') : undefined;
        const limiter = import('./enrichment-limiter');
        if (remembered) {
          const adapter = import('./remembered-map-adapter').then(module => {
            if (active()) initialRead = module.startRememberedRead(storagePathname);
          });
          void Promise.all([coordinator, refreshImport, limiter, import('./remembered-view-state'), import('./remembered-map-evidence'), adapter])
            .then(([api, module, budget, storage, evidence]) => queueDiscovery(module, () => {
              const viewState = state = new storage.RememberedViewState();
              preview = api.startRememberedLocalPreview(latch, callbacks, {
                priority: owner => inView(owner.key),
                ...(refresh ? { addresses: refresh.addressSession } : { startupRemoval: {
                  active,
                  ...(bindingChanges ? { invalidated: bindingChanges.signal } : {}),
                  afterLayout(apply) { if (!canvas?.replayAfterLayout(apply)) apply(); }
                } }),
                limiter: budget.getPageEnrichmentLimiter(win), readCache: signal => viewState.read(signal, initialRead?.adapter),
                accepted(_graph, batch) {
                  if (!active() || transferred) return;
                  for (const result of batch.results) {
                    const owner = evidence.rememberedOwnerEvidence(result);
                    ownerEvidence.set(result.owner.key, owner);
                    for (const warning of owner.warnings ?? []) viewState.warn(warning);
                  }
                  for (const warning of evidence.rememberedScanWarnings(batch)) viewState.warn(warning);
                  publishHistoryWarnings();
                }
              });
            })).catch(fail);
        } else {
          void Promise.all([coordinator, refreshImport, limiter]).then(([api, module, budget]) => queueDiscovery(module, () => {
            const liveCallbacks: PreviewCallbacks = { ...callbacks, painted: () => callbacks.painted('live'),
              settled: empty => callbacks.settled(empty, empty === 'confirmed' ? 'confirmed-empty' : empty === 'unavailable' ? 'unavailable'
                : empty === 'incomplete' ? 'incomplete' : 'settled') };
            preview = api.startLocalPreview(latch, liveCallbacks, {
              limiter: budget.getPageEnrichmentLimiter(win),
              priority: owner => inView(owner.key),
              ...(refresh ? { addresses: refresh.addressSession } : {})
            });
          })).catch(fail);
        }
        void import('./layout-backup-binding').then(module => {
          if (!current()) return;
          backup = module;
          bindBackup();
        }).catch(() => { /* Backup is optional. */ });
      }
      void import('./main').then(module => { if (current()) { renderers = module; advance(); } }).catch(fail);
      void import('./canvas-toolbar').then(module => { if (current()) { toolbar = module; advance(); } }).catch(fail);
    }

    if (discovery) {
      // Discovery can expose the panel before Konva is available.
      const start = discovery;
      discovery = undefined;
      start();
    }
    if (!renderable()) return;
    if (toolbar && !toolbarBinding) {
      toolbarBinding = toolbar.bindCanvasToolbar(root);
      // Toolbar binding can change the remaining viewport before first fit.
      if (!renderable()) return;
    }
    if (!canvas && renderers && toolbarBinding && (!localMode || preview)) {
      canvas = renderers.createCanvasRenderer(root, { localMode, hosted, healthChecksEnabled: healthEnabled });
      if (refresh) canvas.bindDiagnostics(refresh);
      if (destinations) canvas.setNodeDestinations(destinations);
      if (!localMode) {
        if (!options.synthetic?.(canvas, current)) fail();
        else settled = true;
        return;
      }
    }
    if (canvas && preview && !creatingView) {
      creatingView = true;
      if ('scan' in preview && state) {
        refresh?.track(preview.scan);
        view = canvas.createRememberedLocalRenderer(shell, state, refresh?.scan ?? preview.startupRemoval ?? preview.scan, () => {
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
    offline() {
      if (!current()) return;
      // A not-yet-mounted model is discarded with its interrupted pass. Do
      // not replay its staged owner evidence into the next live handoff.
      if (preview?.offline()) {
        startupEpoch += 1;
        ownerEvidence.clear();
        if (!refresh) settled = false;
      }
      refresh?.offline();
    },
    resume() {
      if (disposed || !options.visible()) return;
      if (retired) { if (!options.failed) showRendererError(); return; }
      if (!paused || !current()) return;
      paused = false;
      try {
        drawable = renderable();
        details?.resume();
        shell.resume();
        canvas?.resume();
        preview?.resume();
        refresh?.resume();
        startRefreshAfterLayout();
        advance();
      } catch { fail(); }
    },
    viewportChanged() {
      const next = renderable();
      if (next === drawable) return;
      drawable = next;
      if (!next) return;
      try {
        if (attached) preview?.resume();
        advance();
      } catch { fail(); }
    },
    suspend() {
      if (paused) return;
      paused = true;
      drawable = false;
      visibilityEpoch += 1;
      details?.suspend();
      refresh?.suspend();
      toolbarBinding?.suspend();
      canvas?.suspend();
      preview?.freeze();
      shell.suspend();
      unbindBackup?.();
      unbindBackup = undefined;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const released = retired;
      retired = true;
      try { shell.dispose(); } finally { if (!released) releaseResources(); }
    }
  };
}

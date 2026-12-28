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
import type { TopologyRefresh } from './topology-refresh';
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
}) {
  const win = root.ownerDocument.defaultView!;
  const { url, hosted } = options;
  // No host/standalone alias and no cross-path fallback. Transfer is explicit via v2 backups.
  const storagePathname = url.pathname;
  const localMode = shell.isRealMode;
  const remembered = localMode && url.searchParams.get('rememberedMap') !== 'off';
  const rolling = url.searchParams.get('refresh') !== 'off';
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
  let startingRefresh = false;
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
  let pendingFailure = false;
  let toolbarBinding: ReturnType<typeof toolbarModule.bindCanvasToolbar> | undefined;
  let unbindBackup: (() => void) | undefined;
  let discovery: (() => void) | undefined;
  let unsubscribeSummary: (() => void) | undefined;
  let refresh: TopologyRefresh | undefined;
  let scene: LocalGraph | undefined;
  let renderers: typeof rendererModule | undefined;
  let toolbar: typeof toolbarModule | undefined;
  let backup: typeof backupModule | undefined;

  const current = () => !retired && shell.generation === generation && win.location.pathname === storagePathname;
  const active = () => current() && !paused && options.visible();
  // Listen before the first startup import/read. No inventory is needed to
  // distrust absence after a save; this hint does not authorize another read.
  const bindingChanges = remembered && !rolling ? observeStartupBindingChanges() : undefined;
  const inView = (key: string) => canvas?.ownerInView(key) ?? false;
  const details = localMode && discoveryToggle
    ? createDiscoveryPanel(root, key => active() && !!canvas?.locateDiscoveryNode(key), {
      refreshEnabled: rolling,
      healthEnabled: rolling && url.searchParams.get('health') !== 'off'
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
    refresh?.dispose();
    bindingChanges?.stop?.();
    root.removeEventListener(sceneCountsEvent, onSceneCounts);
    destinations = undefined;
    details?.dispose();
    unsubscribeSummary?.();
    unsubscribeSummary = undefined;
    if (discoveryToggle) discoveryToggle.hidden = true;
    initialRead?.cancel();
    preview?.cancel();
    unbindBackup?.();
    toolbarBinding?.dispose();
    canvas?.dispose();
    state?.dispose();
    ownerEvidence.clear();
    initialRead = state = preview = canvas = view = unbindBackup = toolbarBinding = undefined;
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
      scene = graph;
      if (batch.uiDestinations || batch.localSnapshot || batch.discoveries.length || batch.results.length) refresh?.initial(batch);
      // Attachment can replay counts without transport evidence. Keep the
      // live, revocable view for this scan rather than copying its addresses.
      if (batch.uiDestinations) {
        destinations = batch.uiDestinations;
        canvas?.setNodeDestinations(destinations);
      }
      if (attached) view?.progress(graph, batch);
      else shell.update({ discovered: graph.nodes.size, shown: 0, inspected: batch.counts.read + batch.counts.partial,
        pending: batch.counts.pending, queue: batch.counts, inventory: batch.inventory,
        state: shell.releaseReason ? 'waiting' : 'discovering' });
      // The graph patch and progress can both be deferred by a layout save.
      // Publish diagnostics behind those patches, including the last batch.
      const updateDetails = () => {
        if (!current()) return;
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
      const settleDetails = () => { if (current()) details?.settle(); };
      if (!canvas?.replayAfterLayout(settleDetails)) settleDetails();
      shell.settled({ emptyConfirmed: empty === 'confirmed', failed: empty === 'unavailable', incomplete: empty === 'incomplete', liveOutcome });
    },
    failed: fail
  };

  function publishHistoryWarnings() {
    if (!details || !state || !current()) return;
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
    if (!active() || !preview || !view || attached) return;
    attached = true;
    if ('scan' in preview && 'mountLive' in view.renderer) preview.attach(view.renderer);
    else if (!('scan' in preview) && 'mount' in view.renderer) preview.attach(view.renderer);
    else { fail(); return; }
    startRefreshAfterLayout();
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
        const coordinator = Promise.all([import('./preview-coordinator'),
          rolling ? import('./topology-refresh') : undefined]).then(([api, module]) => {
          if (module && current() && typeof win.fetch === 'function') {
            refresh = new module.TopologyRefresh(win, storagePathname, remembered, url.searchParams.get('health') !== 'off', {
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
                if (batch.finish) {
                  details?.settle();
                  // Attachment installs a renderer but does not mean a stage
                  // was painted. Update the empty shell after outage recovery.
                  if (members.size === 0) {
                    const failed = batch.inventory.state === 'failed' && batch.inventory.local === 'unknown';
                    shell.settled({
                      emptyConfirmed: !failed && members.size === 0 && batch.inventory.local === 'known' && batch.inventory.state === 'complete',
                      failed,
                      incomplete: !failed && (batch.inventory.local !== 'known' || batch.inventory.state !== 'complete' || batch.counts.unsuccessful > 0 || batch.counts.partial > 0 || batch.counts.pending > 0)
                    });
                  }
                }
                if (batch.inventory.state !== 'failed' && batch.inventory.local !== 'unknown') {
                  shell.setAdmittedCount(members.size);
                }
              }
            });
          }
          return api;
        });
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
              };
              advance();
            }).catch(fail);
        } else {
          void Promise.all([coordinator, limiter]).then(([api, budget]) => {
            discovery = () => {
              const liveCallbacks: PreviewCallbacks = { ...callbacks, painted: () => callbacks.painted('live'),
                settled: empty => callbacks.settled(empty, empty === 'confirmed' ? 'confirmed-empty' : empty === 'unavailable' ? 'unavailable'
                  : empty === 'incomplete' ? 'incomplete' : 'settled') };
              preview = api.startLocalPreview(shell, liveCallbacks, { limiter: budget.getPageEnrichmentLimiter(win),
                priority: owner => inView(owner.key),
                ...(refresh ? { addresses: refresh.addressSession } : {}) });
            };
            advance();
          }).catch(fail);
        }
        void import('./layout-backup-binding').then(module => { backup = module; bindBackup(); }).catch(() => { /* Backup is optional. */ });
      }
      void import('./main').then(module => { renderers = module; advance(); }).catch(fail);
      void import('./canvas-toolbar').then(module => { toolbar = module; advance(); }).catch(fail);
    }

    if (!preview && discovery) {
      // Discovery can expose the panel before Konva is available.
      if (refresh) details?.bindDiagnostics(refresh, (key, sample) => active() && !!canvas?.inspectFault(key, sample));
      discovery();
    }
    if (toolbar && !toolbarBinding) toolbarBinding = toolbar.bindCanvasToolbar(root);
    // Toolbar binding can change the toolbar's intrinsic layout. Let that
    // synchronous DOM setup finish before the renderer measures its first
    // drawable viewport and chooses the initial camera fit.
    if (!canvas && renderers && toolbar && (!localMode || preview)) {
      canvas = renderers.createCanvasRenderer(root, { localMode, hosted,
        healthChecksEnabled: rolling && url.searchParams.get('health') !== 'off' });
      if (refresh) canvas.bindDiagnostics(refresh);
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
      // A not-yet-mounted model is discarded with its interrupted pass. Do
      // not replay its staged owner evidence into the next live handoff.
      if (preview?.offline()) {
        ownerEvidence.clear();
        if (!refresh) settled = false;
      }
    },
    resume() {
      if (!paused || !current() || !options.visible()) return;
      paused = false;
      details?.resume();
      shell.resume();
      canvas?.resume();
      preview?.resume();
      refresh?.resume();
      startRefreshAfterLayout();
      try { advance(); } catch { fail(); }
    },
    suspend() {
      if (paused) return;
      paused = true;
      visibilityEpoch += 1;
      details?.suspend();
      refresh?.suspend();
      canvas?.suspend();
      toolbarBinding?.suspend();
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

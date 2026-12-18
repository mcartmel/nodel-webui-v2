import './startup-shell';
import type { startLocalPreview, startRememberedLocalPreview, PreviewCallbacks, RememberedPreviewCallbacks } from './preview-coordinator';
import type { createLocalRenderer, createRememberedLocalRenderer } from './main';
import { getPageEnrichmentLimiter } from './enrichment-limiter';
import { startRememberedRead } from './remembered-map-adapter';
import type { RememberedViewState } from './remembered-view-state';
import type { RememberedOwnerEvidence } from './remembered-map-evidence';

const shell = window.topologyStartupShell;
const url = new URL(window.location.href);
const localMode = shell?.isRealMode === true;
const generation = shell?.generation;
const sizeSelect = document.querySelector<HTMLSelectElement>('[data-node-count]');
const summary = document.querySelector<HTMLElement>('[data-fixture-summary]');
// Off never opens the durable store on startup or mutates it. Explicit export may read its layout.
// Explicit off preserves the live-only rollback path; synthetic mode stays isolated.
const remembered = localMode && url.searchParams.get('rememberedMap') !== 'off';
const initialRead = remembered ? startRememberedRead(url.pathname) : undefined;
type LegacyRun = ReturnType<typeof startLocalPreview>;
type RememberedRun = ReturnType<typeof startRememberedLocalPreview>;
type View = Awaited<ReturnType<typeof createLocalRenderer>> | ReturnType<typeof createRememberedLocalRenderer>;
let preview: LegacyRun | RememberedRun | undefined;
let view: View | undefined;
let state: RememberedViewState | undefined;
let unbindBackup: (() => void) | undefined;
let frozen = false;
let disposed = false;
let failed = false;
const active = () => !disposed && !failed && generation === shell?.generation;

function syncSizeSelect() {
  if (!sizeSelect) return;
  const nodes = String(Number(url.searchParams.get('nodes')));
  sizeSelect.value = localMode ? 'local' : [...sizeSelect.options].some((option) => option.value === nodes) ? nodes : '9';
}

function selectSource() {
  if (!sizeSelect) return;
  const next = new URL(url);
  if (sizeSelect.value === 'local') {
    next.searchParams.set('source', 'local');
    next.searchParams.delete('nodes');
  } else if (sizeSelect.selectedOptions.length) {
    next.searchParams.delete('source');
    next.searchParams.set('nodes', sizeSelect.value);
  } else return;
  if (next.href !== url.href) window.location.assign(next);
}

function onPageHide(event: PageTransitionEvent) {
  if (event.persisted) {
    frozen = true;
    shell?.setLayoutFrozen(true);
    view?.setFrozen(true);
    preview?.freeze();
    return;
  }
  disposed = true;
  initialRead?.cancel();
  preview?.cancel();
  view?.dispose();
  state?.dispose();
  unbindBackup?.();
  shell?.setGeneration();
  sizeSelect?.removeEventListener('change', selectSource);
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('pageshow', onPageShow);
}

function onPageShow(event: PageTransitionEvent) {
  if (!event.persisted || !active()) return;
  syncSizeSelect();
  frozen = false;
  shell?.setLayoutFrozen(false);
  preview?.resume();
  view?.setFrozen(false);
}

function renderFailed() {
  if (!active()) return;
  failed = true;
  initialRead?.cancel();
  preview?.cancel();
  view?.dispose();
  state?.dispose();
  unbindBackup?.();
  shell?.setRendererError();
  const failure = document.querySelector<HTMLElement>('.canvas-failure');
  if (failure) {
    failure.classList.remove('is-visually-hidden');
    failure.textContent = localMode ? 'Local topology canvas could not be rendered.' : 'Canvas rendering is unavailable in this browser.';
    failure.hidden = false;
  }
}

syncSizeSelect();
sizeSelect?.addEventListener('change', selectSource);
window.addEventListener('pagehide', onPageHide);
window.addEventListener('pageshow', onPageShow);

if (localMode && shell) {
  const label = document.querySelector<HTMLElement>('[data-experiment-label]');
  const title = document.querySelector<HTMLElement>('.experiment-header h1');
  const coverage = document.querySelector<HTMLElement>('[data-inventory-scope]');
  if (label) label.textContent = 'Read-only local configuration';
  if (coverage) coverage.hidden = false;
  if (title) title.textContent = 'Local network topology';
  if (summary) summary.textContent = 'Loading local configuration…';
  document.title = 'Local network topology · Konva canvas experiment';

  // These independent async imports let the read-only pass run before the
  // renderer loads, and put renderer chunk/dependency failures inside a catch.
  const limiter = getPageEnrichmentLimiter(window);
  const progress: PreviewCallbacks['progress'] = (graph, batch) => {
    if (!active()) return;
    if (view) view.progress(graph, batch);
    else shell.update({ discovered: graph.nodes.size, shown: 0, inspected: batch.counts.read + batch.counts.partial,
      state: shell.releaseReason ? 'waiting' : 'discovering' });
  };
  const callbacks: RememberedPreviewCallbacks = {
    progress,
    painted(source) { if (active() && shell.painted(generation, source)) view?.painted(); },
    settled(empty, liveOutcome) {
      if (active()) shell.settled({ emptyConfirmed: empty === 'confirmed', failed: empty === 'unavailable', incomplete: empty === 'incomplete', liveOutcome });
    },
    failed: renderFailed
  };
  // Queue the small discovery/storage chunks before the canvas renderer. The
  // first IDB transaction can then overlap Konva transfer and initialization.
  const storageModule = remembered ? import('./remembered-view-state') : undefined;
  const coordinator = import('./preview-coordinator');
  const ownerEvidence = new Map<string, RememberedOwnerEvidence>();
  let transferred = false;
  const discovery = storageModule ? Promise.all([coordinator, storageModule, import('./remembered-map-evidence')])
    .then(([{ startRememberedLocalPreview }, { RememberedViewState }, evidence]) => {
      if (!active()) return;
      state = new RememberedViewState();
      const storage = state;
      const run = startRememberedLocalPreview(shell, callbacks, {
        limiter, readCache: signal => storage.read(signal, initialRead?.adapter),
        accepted(_graph, batch) {
          if (transferred) return;
          for (const result of batch.results) ownerEvidence.set(result.owner.key, evidence.rememberedOwnerEvidence(result));
          for (const warning of evidence.rememberedScanWarnings(batch)) storage.warn(warning);
        }
      });
      preview = run;
      if (frozen) run.freeze();
      return run;
    }) : coordinator.then(({ startLocalPreview }) => {
      if (!active()) return;
      const run = startLocalPreview(shell, { ...callbacks, painted: () => callbacks.painted('live'), settled: empty => {
        callbacks.settled(empty, empty === 'confirmed' ? 'confirmed-empty' : empty === 'unavailable' ? 'unavailable' : empty === 'incomplete' ? 'incomplete' : 'settled');
      } }, { limiter });
      preview = run;
      if (frozen) run.freeze();
      return run;
    });
  const renderer = import('./main').then(async (renderers) => {
    if (!active()) return;
    const run = await discovery;
    if (!active() || !run) return;
    if ('scan' in run && state) {
      const next = renderers.createRememberedLocalRenderer(shell, state, run.scan, () => {
        transferred = true;
        const evidence = [...ownerEvidence.values()];
        ownerEvidence.clear();
        return evidence;
      });
      view = next;
      next.setFrozen(frozen);
      run.attach(next.renderer);
    } else if (!('scan' in run)) {
      const next = await renderers.createLocalRenderer(shell);
      if (!active()) { next.dispose(); return; }
      view = next;
      next.setFrozen(frozen);
      run.attach(next.renderer);
    }
    if (active() && view) {
      const controller = view.backup;
      void import('./layout-backup-binding').then(({ bindLayoutBackup }) => {
        if (active()) unbindBackup = bindLayoutBackup({ ...controller, sourcePage: url.pathname });
      }).catch(() => { /* Backup controls must not interrupt topology rendering. */ });
    }
  });
  void Promise.all([discovery, renderer]).catch(renderFailed);
} else {
  void import('./main').then((module) => { if (active() && !module.mountSynthetic(active)) renderFailed(); }).catch(renderFailed);
}

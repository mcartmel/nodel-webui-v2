import type { PreviewDiscoveryOutcome, PreviewPaintSource, PreviewRelease } from './preview-coordinator';
import type { RemoteEnrichmentCounts, RemoteInventoryProgress } from './remote-enrichment';
import type { LayoutCommandResult, LayoutPolicy, LayoutProposal } from './layout-proposal';
import { renderArrangePreview } from './arrange-preview';
import { formatDiscoveryCount } from './discovery-count';
import type { DiscoverySummary } from './discovery-summary';

export type StartupShellAction = 'show-now' | 'preview-release' | 'show-all-discovered' | 'arrange-by-connections';
export type PreviewReleaseReason = PreviewRelease;
// The scene move and Undo are published, but the background writer has not confirmed durability.
export type StagedLayoutResult = { readonly status: 'staged' };
type LayoutCommit = (temporary: boolean) => Promise<LayoutCommandResult | StagedLayoutResult>;
type GroupLayoutKind = 'group' | 'move' | 'arrange' | 'resize' | 'undo-resize' | 'area';
type GroupLayoutCommand = { commit: LayoutCommit; kind: GroupLayoutKind };

export interface StartupShellCounts {
  discovered: number;
  shown: number;
  inspected: number;
  queue?: RemoteEnrichmentCounts;
  inventory?: RemoteInventoryProgress;
  pending?: number;
  unsuccessful?: number;
  noRoute?: number;
  coverage?: string;
  state?: 'discovering' | 'waiting' | 'running';
}

export interface StartupShellSettlement {
  emptyConfirmed?: boolean;
  failed?: boolean;
  incomplete?: boolean;
  /** Live discovery can be empty or unavailable while a remembered map is visible. */
  liveOutcome?: PreviewDiscoveryOutcome;
}

export interface TopologyStartupShell {
  readonly isRealMode: boolean;
  readonly previewDeadline: number;
  readonly showNowRequested: boolean;
  readonly released: boolean;
  readonly releaseReason: PreviewReleaseReason | undefined;
  readonly generation: number;
  release(reason?: PreviewReleaseReason): void;
  painted(generation?: number, source?: PreviewPaintSource): boolean;
  update(counts: StartupShellCounts): void;
  setAdmittedCount(count: number): void;
  setDiscoverySummary(summary: DiscoverySummary): void;
  settled(result?: StartupShellSettlement): void;
  setControls(options: { showAll?: boolean; arrange?: boolean }): void;
  setArrangePreflight(callback: (signal: AbortSignal) => boolean | LayoutProposal | Promise<boolean | LayoutProposal>,
    validate?: () => boolean, canOpen?: () => boolean): void;
  setArrangeCommit(callback: (temporary: boolean) => Promise<LayoutCommandResult>): void;
  setArrangePolicy(policy: LayoutPolicy): void;
  onArrangePolicy(callback: (policy: LayoutPolicy) => void): void;
  onArrangeApplied(callback: (policy: LayoutPolicy) => void): void;
  saveGroupLayout(callback: LayoutCommit, kind?: GroupLayoutKind): boolean;
  setLayoutFrozen(frozen: boolean): void;
  suspend(): void;
  resume(): void;
  dispose(): void;
  setRendererError(): void;
  retain(): void;
  setGeneration(): number;
  on(action: StartupShellAction, callback: () => void): () => void;
  onRelease(callback: () => void): () => void;
}

declare global {
  interface Window {
    __topologyShowNowRequested?: boolean;
    topologyStartupShell?: TopologyStartupShell;
  }
}

export function previewWaitMs(mode: string, value: unknown): number {
  if (mode === 'konva-preview-test' && (value === '0' || value === '1500' || value === '3000')) return Number(value);
  return 0;
}

const renderedCountsPattern = /^([\d,]+) discovered · [\d,]+ shown(?: · |$)/;

// Pending includes nodes being read. The queue can grow as we discover peers;
// neither the displayed card count nor the separate wiring checks are its total.
function queueDisplay(activity: HTMLElement) {
  const field = (name: string) => activity.querySelector<HTMLElement>(`[data-queue-${name}]`);
  const badge = field('badge'), left = field('left'), summary = field('summary');
  const results = field('results'), read = field('read'), partial = field('partial'), failed = field('failed');
  const note = field('note');
  const progress = activity.querySelector<HTMLProgressElement>('[data-queue-progress]');
  const write = (element: HTMLElement | null, text: string) => {
    if (!element) return;
    if (element.textContent !== text) element.textContent = text;
    if (element.hidden !== !text) element.hidden = !text;
  };
  return (counts: StartupShellCounts, _historical: string) => {
    const { queue, inventory } = counts;
    const pending = queue?.pending ?? counts.pending;
    const total = queue?.total ?? 0;
    const processed = total - (queue?.pending ?? 0);
    const remaining = pending ? `${formatDiscoveryCount(pending)} pending` : 'Discovering…';
    write(badge, remaining);
    write(left, pending ? `${formatDiscoveryCount(pending)} left` : '');
    if (progress) {
      progress.hidden = !total || !pending;
      if (total) {
        progress.max = total;
        progress.value = processed;
      }
    }
    const status = total ? `${formatDiscoveryCount(processed)} of ${formatDiscoveryCount(total)} ${total === 1 ? 'node' : 'nodes'} processed so far`
      : pending ? 'Checking discovered nodes…' : 'Looking for nodes…';
    write(summary, status);
    if (results) results.hidden = !total;
    if (queue && total) {
      write(read, formatDiscoveryCount(queue.read));
      write(partial, formatDiscoveryCount(queue.partial));
      write(failed, formatDiscoveryCount(queue.unsuccessful));
      failed?.toggleAttribute('data-warning', queue.unsuccessful > 0);
    }
    const coverageWarning = inventory?.state === 'failed' ? 'HTTP inventory unavailable'
      : inventory?.state === 'limited' ? 'HTTP inventory incomplete'
        : inventory?.local === 'unknown' ? 'Local inventory unavailable'
          : inventory?.local === 'limited' ? 'Local inventory incomplete' : '';
    write(note, coverageWarning);
    const outcomes = queue && total ? `${formatDiscoveryCount(queue.read)} complete, ${formatDiscoveryCount(queue.partial)} partial, ${formatDiscoveryCount(queue.unsuccessful)} failed` : '';
    return ['Discovery queue', remaining, status, outcomes, coverageWarning].filter(Boolean).join('. ');
  };
}

export function createTopologyStartupShell(root: Document | HTMLElement, win: Window, navigationStartedAt = Date.now(), waitMs = 0,
  options: { localMode?: boolean; standalone?: boolean; suspended?: boolean } = {}): TopologyStartupShell {
  const doc = root.ownerDocument ?? root;
  const standalone = options.standalone ?? root === doc;
  const realMode = options.localMode ?? (doc.documentElement.dataset.topologyRealMode === 'true' || new URLSearchParams(win.location.search).get('source') === 'local');
  const scrim = root.querySelector<HTMLElement>('[data-topology-scrim]');
  const status = root.querySelector<HTMLElement>('[data-topology-status]');
  const activity = root.querySelector<HTMLElement>('[data-topology-activity]');
  const showNow = root.querySelector<HTMLButtonElement>('[data-topology-show-now]');
  const showAll = root.querySelector<HTMLButtonElement>('[data-topology-show-all]');
  const arrange = root.querySelector<HTMLButtonElement>('[data-topology-arrange]');
  const arrangeSplit = root.querySelector<HTMLElement>('[data-arrange-split]');
  const arrangePolicyPicker = root.querySelector<HTMLSelectElement>('[data-arrange-policy]');
  const arrangeReview = root.querySelector<HTMLElement>('[data-arrange-review]');
  const reviewPolicy = root.querySelector<HTMLSelectElement>('[data-arrange-review-policy]');
  const arrangeDialog = root.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]');
  const arrangeForm = root.querySelector<HTMLFormElement>('[data-topology-arrange-form]');
  const arrangeStatus = root.querySelector<HTMLElement>('[data-topology-arrange-status]');
  const layoutStatus = root.querySelector<HTMLElement>('[data-topology-layout-status]');
  const savingStatus = root.querySelector<HTMLElement>('[data-topology-layout-saving]');
  const arrangeConfirm = root.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]');
  const arrangeCancel = root.querySelector<HTMLButtonElement>('[data-topology-arrange-cancel]');
  const arrangeTemporary = root.querySelector<HTMLButtonElement>('[data-topology-arrange-temporary]');
  const arrangeTitle = root.querySelector<HTMLElement>('#topology-arrange-title');
  const arrangeDescription = root.querySelector<HTMLElement>('#topology-arrange-description');
  const defaultTitle = arrangeTitle?.textContent ?? '';
  const fixtureSummary = root.querySelector<HTMLElement>('[data-fixture-summary]');
  const shortSummary = root.querySelector<HTMLElement>('[data-topology-short-summary]');
  const discoveryToggle = root.querySelector<HTMLButtonElement>('[data-discovery-toggle]');
  const accessibleSummary = root.querySelector<HTMLElement>('[data-topology-accessible-summary]');
  const mapStatus = root.querySelector<HTMLElement>('[data-topology-map-status]');
  const countsText = root.querySelector<HTMLElement>('[data-topology-counts]');
  const activityTooltip = root.querySelector<HTMLElement>('[data-topology-activity-tooltip]');
  const renderQueue = activity && queueDisplay(activity);
  const progressBar = root.querySelector<HTMLElement>('.topology-startup-bar');
  const lifetime = new AbortController();
  const listenerOptions = { signal: lifetime.signal };
  const previewDeadline = navigationStartedAt + waitMs;
  const listeners = new Map<StartupShellAction, Set<() => void>>();
  const releaseListeners = new Set<() => void>();
  let generation = 1;
  let released = false;
  let releaseReason: PreviewReleaseReason | undefined;
  let painted: PreviewPaintSource | undefined;
  let terminal = false;
  let terminalOutcome: PreviewDiscoveryOutcome | 'renderer-unavailable' | undefined;
  let deadlineTimer: number | undefined;
  let lastCounts: StartupShellCounts = { discovered: 0, shown: 0, inspected: 0, state: 'discovering' };
  let admittedCount: number | undefined;
  let hasDiscoverySummary = false;
  let showRequested = standalone && Boolean(win.__topologyShowNowRequested);
  let suspended = options.suspended === true;
  let arrangePreflight: Parameters<TopologyStartupShell['setArrangePreflight']>[0] | undefined;
  let canOpenArrange: (() => boolean) | undefined;
  let arrangeValidation: (() => boolean) | undefined;
  let arrangeDialogGeneration: number | undefined;
  let arrangeCommit: LayoutCommit | undefined;
  let arrangePolicy: LayoutPolicy = 'automatic';
  let reviewOpenedWith: LayoutPolicy = 'automatic';
  let onArrangePolicy: (policy: LayoutPolicy) => void = () => {};
  let onArrangeApplied: (policy: LayoutPolicy) => void = () => {};
  let groupRecovery: GroupLayoutCommand | undefined;
  let operation: { generation: number; interrupted: boolean } | undefined;
  let layoutFrozen = false;
  let savingTimer: number | undefined;
  let slowTimer: number | undefined;
  let layoutStatusTimer: number | undefined;
  let preparingArrange = false;
  let preflightSerial = 0;
  let preflightController: AbortController | undefined;
  let recoverable = false;
  let recovery = false;

  const clearSavingStatus = () => {
    win.clearTimeout(savingTimer);
    win.clearTimeout(slowTimer);
    savingTimer = slowTimer = undefined;
    if (savingStatus) { savingStatus.textContent = ''; delete savingStatus.dataset.slow; }
  };
  const clearTimedLayoutStatus = () => {
    win.clearTimeout(layoutStatusTimer);
    layoutStatusTimer = undefined;
    if (layoutStatus && ['Layout saved.', 'Layout unchanged.', 'Arrange: no changes to preview.'].includes(layoutStatus.textContent ?? '')) {
      layoutStatus.textContent = '';
    }
  };
  const showTimedLayoutStatus = (message: 'Layout saved.' | 'Layout unchanged.' | 'Arrange: no changes to preview.') => {
    clearTimedLayoutStatus();
    if (!layoutStatus || layoutStatus.textContent) return;
    layoutStatus.textContent = message;
    layoutStatusTimer = win.setTimeout(() => {
      if (layoutStatus.textContent === message) layoutStatus.textContent = '';
      layoutStatusTimer = undefined;
    }, 2000);
  };

  const emit = (action: StartupShellAction) => {
    for (const callback of listeners.get(action) ?? []) callback();
  };
  const dispatch = (action: StartupShellAction) => {
    if (standalone) win.dispatchEvent(new CustomEvent(`topology-${action}`));
  };
  const historicalStatus = () => {
    if (painted !== 'cache' || terminalOutcome === 'renderer-unavailable') return '';
    switch (terminalOutcome) {
      case 'confirmed-empty': return 'No current nodes found in this scan · Showing saved map';
      case 'unavailable': return 'Live discovery unavailable · Showing saved map';
      case 'incomplete': return 'Live coverage incomplete';
      case 'settled': return '';
      default: return 'Checking saved nodes…';
    }
  };
  const updateShortSummary = () => {
    const historical = historicalStatus();
    if (mapStatus && mapStatus.textContent !== historical) mapStatus.textContent = historical;
    if (!shortSummary && !discoveryToggle) return;
    const source = fixtureSummary?.textContent?.trim() ?? '';
    // Detailed diagnostics are available in the breakdown, not a second
    // native tooltip competing with the accessible summary on its button.
    const countMatch = source.match(renderedCountsPattern);
    const discovered = hasDiscoverySummary ? admittedCount ?? 0
      : admittedCount ?? (countMatch?.[1] ? Number(countMatch[1].replaceAll(',', '')) : lastCounts.discovered);
    // Never include cache-only cards in the scan count. Keep the fallback
    // explicit when the saved map is the only data available.
    const label = !discovered && historical ? historical : `${discovered} ${discovered === 1 ? 'node' : 'nodes'}`;
    if (shortSummary && shortSummary.textContent !== label) shortSummary.textContent = label;
    if (discoveryToggle && !hasDiscoverySummary && !discoveryToggle.hasAttribute('data-discovery-mounted')) {
      const description = historical && historical !== label ? `; ${historical}` : '';
      discoveryToggle.setAttribute('aria-label', `Discovery details: ${label}${description}`);
    }
  };
  const setDiscoverySummary = (summary: DiscoverySummary) => {
    // Initial subscription can happen before the accepted scan is known. Do not
    // let that empty loading snapshot suppress the established shell fallback.
    if (summary.scan.admitted === 0 && summary.scan.pending === 0 && summary.issues.length === 0 &&
      summary.health.mode === 'loading') return;
    hasDiscoverySummary = true;
    admittedCount = summary.scan.admitted;
    updateShortSummary();
    updateActivity();
  };
  const updateActivity = () => {
    if (!realMode || !activity) return;
    const historical = historicalStatus();
    const detailedSummary = fixtureSummary?.textContent?.trim() ?? '';
    // Once the renderer reports scene counts, its detailed summary owns them.
    const counts = renderedCountsPattern.test(detailedSummary) ? '' : [
      `${lastCounts.discovered} discovered${historical ? ' live' : ''}`,
      historical ? '' : `${lastCounts.shown} shown`,
      `${lastCounts.inspected} inspected`,
      lastCounts.pending === undefined ? '' : `${lastCounts.pending} pending`,
      lastCounts.unsuccessful === undefined ? '' : `${lastCounts.unsuccessful} unsuccessful`,
      lastCounts.noRoute === undefined ? '' : `${lastCounts.noRoute} without an advertised route`,
      lastCounts.coverage || ''
    ].filter(Boolean).join(' · ');
    const detail = [historical, counts, detailedSummary].filter(Boolean).join(' · ');
    if (renderQueue) activity.setAttribute('aria-label', renderQueue(lastCounts, historical));
    if (countsText) countsText.textContent = detail;
    if (accessibleSummary) accessibleSummary.textContent = detail;
  };
  const showActivityTooltip = (visible: boolean) => {
    if (!activityTooltip || activityTooltip.hidden === !visible) return;
    activityTooltip.hidden = !visible;
    if (activity) activity.dataset.hover = String(visible);
  };
  let dismissedHover = false;
  activity?.addEventListener('focus', () => { if (!suspended && !activity.hidden) showActivityTooltip(true); }, listenerOptions);
  activity?.addEventListener('blur', () => showActivityTooltip(false), listenerOptions);
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && activityTooltip && !activityTooltip.hidden) {
      dismissedHover = doc.activeElement !== activity;
      showActivityTooltip(false);
    }
  }, listenerOptions);
  const inside = (element: HTMLElement, event: PointerEvent, extendBelow = 0) => {
    const rect = element.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom + extendBelow;
  };
  (root as HTMLElement).addEventListener('pointermove', event => {
    if (!activity || activity.hidden || suspended || event.pointerType === 'touch' || doc.activeElement === activity) return;
    // Keep it open across the small gap without blocking map gestures.
    const overBadge = inside(activity, event);
    if (!overBadge) dismissedHover = false;
    if (!dismissedHover) showActivityTooltip(overBadge || Boolean(activityTooltip && !activityTooltip.hidden && inside(activityTooltip, event, 8)));
  }, listenerOptions);
  (root as HTMLElement).addEventListener('pointerdown', event => {
    if (!activity || activity.hidden || suspended || event.pointerType !== 'touch') return;
    showActivityTooltip(Boolean(activityTooltip?.hidden && inside(activity, event)));
  }, { ...listenerOptions, capture: true }); // Select mode consumes pointerdown on the canvas.
  (root as HTMLElement).addEventListener('pointerleave', event => {
    dismissedHover = false;
    if (event.pointerType !== 'touch' && doc.activeElement !== activity) showActivityTooltip(false);
  }, listenerOptions);
  const summaryObserver = realMode && fixtureSummary
    ? new MutationObserver(() => { updateShortSummary(); updateActivity(); })
    : undefined;
  const observeSummary = () => {
    if (fixtureSummary) summaryObserver?.observe(fixtureSummary, { childList: true, characterData: true, subtree: true });
  };

  const onShowNow = () => {
    if (suspended) return;
    showRequested = true;
    if (standalone) win.__topologyShowNowRequested = true;
    shell.release('show-now');
  };
  if (standalone) win.addEventListener('topology-show-now', onShowNow, listenerOptions);
  showNow?.addEventListener('click', onShowNow, listenerOptions);
  showAll?.addEventListener('click', () => {
    if (!suspended) { emit('show-all-discovered'); dispatch('show-all-discovered'); }
  }, listenerOptions);
  arrangePolicyPicker?.addEventListener('change', () => {
    if (operation || layoutFrozen) { arrangePolicyPicker.value = arrangePolicy; return; }
    const value = arrangePolicyPicker.value;
    if (value !== 'automatic' && value !== 'directional' && value !== 'balanced') return;
    arrangePolicy = value;
    onArrangePolicy(value);
  }, listenerOptions);
  const startLayoutDialog = (group?: GroupLayoutCommand) => {
    if (!arrangeDialog) return;
    arrangeDialogGeneration = generation;
    recoverable = recovery = false;
    groupRecovery = group;
    if (arrangeReview) arrangeReview.hidden = !!group || !arrangeCommit;
    if (reviewPolicy) reviewPolicy.value = arrangePolicy;
    if (arrangeConfirm) { arrangeConfirm.hidden = false; arrangeConfirm.textContent = 'Confirm'; }
    if (arrangeTemporary) arrangeTemporary.hidden = true;
    if (arrangeStatus) arrangeStatus.textContent = '';
    if (!group) arrangeDialog.setAttribute('data-arrange-pending', '');
    else arrangeDialog.removeAttribute('data-arrange-pending');
    if (arrangeTitle) arrangeTitle.textContent = !group ? defaultTitle : group.kind === 'group' ? 'Save group layout'
      : group.kind === 'area' ? 'Save area edit' : group.kind === 'move' ? 'Undo move' : group.kind === 'resize' ? 'Save card size' : group.kind === 'undo-resize' ? 'Undo resize' : 'Undo Arrange';
    if (arrangeDescription) {
      if (group) arrangeDescription.textContent = group.kind === 'group' ? 'This move is too large for temporary reload protection. Save all positions together.'
        : group.kind === 'area' ? 'Save this visual annotation with the layout. Nodes and connections will not change.'
        : group.kind === 'resize' ? 'Save the requested card size and its layout dependencies together.'
          : 'Restore the previous layout together, without changing the camera or connections.';
      else {
        arrangeDescription.textContent = 'Pinned cards stay in place.';
      }
    }
    arrangeDialog.showModal();
  };
  const prepareArrange = () => {
    if (!arrangeDialog || !arrangePreflight) return;
    const serial = ++preflightSerial;
    preflightController?.abort();
    const controller = preflightController = new AbortController();
    preparingArrange = true;
    recoverable = false;
    const miniatures = arrangeReview?.querySelector<HTMLElement>('[data-arrange-miniatures]');
    const summary = arrangeReview?.querySelector('[data-arrange-summary]');
    if (miniatures) miniatures.hidden = true;
    if (summary) summary.textContent = '';
    if (arrangeStatus) arrangeStatus.textContent = 'Checking layout candidates…';
    if (arrangeConfirm) { arrangeConfirm.disabled = true; arrangeConfirm.hidden = false; }
    if (arrangeTemporary) arrangeTemporary.hidden = true;
    void Promise.resolve().then(() => !controller.signal.aborted && arrangePreflight!(controller.signal)).then(ready => {
      if (serial !== preflightSerial || controller.signal.aborted || !arrangeDialog.open || arrangeDialogGeneration !== generation) return;
      preparingArrange = false;
      if (arrangeConfirm) arrangeConfirm.disabled = false;
      if (ready) {
        if (arrangeStatus) arrangeStatus.textContent = '';
        if (typeof ready !== 'boolean' && arrangeReview) renderArrangePreview(arrangeReview, ready);
        arrangeDialog.removeAttribute('data-arrange-pending');
      }
      else {
        showTimedLayoutStatus('Arrange: no changes to preview.');
        closeArrange();
      }
    }).catch(() => {
      if (serial !== preflightSerial || !arrangeDialog.open) return;
      preparingArrange = false;
      arrangeDialog.removeAttribute('data-arrange-pending');
      if (arrangeStatus) arrangeStatus.textContent = 'Layout proposal unavailable. Cancel and try again.';
      if (arrangeConfirm) arrangeConfirm.disabled = true;
      arrangeCancel?.focus();
    });
  };
  arrange?.addEventListener('click', () => {
    if (!realMode || !arrangeDialog || root.querySelector('dialog[open]') || operation || layoutFrozen || !arrangePreflight || canOpenArrange?.() === false) return;
    reviewOpenedWith = arrangePolicy;
    startLayoutDialog();
    prepareArrange();
  }, listenerOptions);
  reviewPolicy?.addEventListener('change', () => {
    const value = reviewPolicy.value;
    if (!arrangeDialog?.open || recovery || operation || (value !== 'automatic' && value !== 'directional' && value !== 'balanced')) return;
    arrangePolicy = value;
    if (arrangePolicyPicker) arrangePolicyPicker.value = value;
    onArrangePolicy(value);
    prepareArrange();
  }, listenerOptions);
  const setDialogBusy = (busy: boolean) => {
    for (const button of [arrangeConfirm, arrangeCancel, arrangeTemporary]) if (button) button.disabled = busy;
    if (reviewPolicy) reviewPolicy.disabled = busy || recovery;
  };
  const isInsideArrangeDialog = (event: Event) => {
    if (!(event instanceof MouseEvent)) return false;
    const rect = arrangeDialog!.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  const canDismissArrange = () => arrangeDialog?.open === true && arrangeDialogGeneration === generation &&
    !operation && !layoutFrozen && !recovery && !groupRecovery;
  let arrangePointerStartedInside = false;
  let arrangePointerId: number | undefined;
  doc.addEventListener('pointerdown', event => {
    arrangePointerId = event.pointerId;
    arrangePointerStartedInside = !!arrangeDialog?.open && isInsideArrangeDialog(event);
  }, listenerOptions);
  doc.addEventListener('pointerup', event => {
    if (arrangePointerId !== event.pointerId) return;
    const startedInside = arrangePointerStartedInside;
    arrangePointerId = undefined;
    arrangePointerStartedInside = false;
    if (!startedInside && arrangeDialog && !isInsideArrangeDialog(event) && canDismissArrange()) {
      event.preventDefault();
      closeArrange();
    }
  }, listenerOptions);
  doc.addEventListener('pointercancel', event => {
    if (arrangePointerId === event.pointerId) { arrangePointerId = undefined; arrangePointerStartedInside = false; }
  }, listenerOptions);
  const closeArrange = (applied = false, restoreFocus = true) => {
    preflightSerial += 1;
    preflightController?.abort(); preflightController = undefined; preparingArrange = false;
    if (arrangeStatus) arrangeStatus.textContent = '';
    const group = groupRecovery !== undefined;
    groupRecovery = undefined;
    recoverable = recovery = false;
    setDialogBusy(false);
    arrangeDialog?.removeAttribute('data-arrange-pending');
    if (!group && !applied && arrangePolicy !== reviewOpenedWith) {
      arrangePolicy = reviewOpenedWith;
      if (arrangePolicyPicker) arrangePolicyPicker.value = arrangePolicy;
      onArrangePolicy(arrangePolicy);
    }
    arrangeDialogGeneration = undefined;
    if (arrangeDialog?.open) arrangeDialog.close();
    if (!group && restoreFocus) arrange?.focus();
  };
  const invalidateLayoutUI = () => {
    operation = undefined;
    clearSavingStatus();
    clearTimedLayoutStatus();
    if (arrangeDialogGeneration !== undefined) closeArrange(false, false);
    else setDialogBusy(false);
  };
  arrangeDialog?.addEventListener('cancel', event => { event.preventDefault(); if (!layoutFrozen && !operation) closeArrange(); }, listenerOptions);
  const runLayout = async (commit: LayoutCommit, temporary: boolean, group?: GroupLayoutCommand, fromDialog = false) => {
    const token = operation = { generation, interrupted: false };
    clearSavingStatus();
    clearTimedLayoutStatus();
    if (fromDialog) {
      if (arrangeStatus) {
        arrangeStatus.textContent = temporary ? 'Applying temporary layout…' : 'Saving layout…';
        arrangeStatus.focus();
      }
      setDialogBusy(true);
    } else if (savingStatus) {
      savingTimer = win.setTimeout(() => {
        if (operation === token && !layoutFrozen) savingStatus.textContent = 'Saving layout…';
      }, 250);
      slowTimer = win.setTimeout(() => {
        if (operation === token && !layoutFrozen) savingStatus.dataset.slow = 'true';
      }, 2000);
    }
    let result: LayoutCommandResult | StagedLayoutResult;
    try { result = await commit(temporary); }
    catch (error) {
      if (operation === token) {
        operation = undefined;
        clearSavingStatus();
        setDialogBusy(false);
      }
      throw error;
    }
    if (operation !== token || token.generation !== generation) return;
    operation = undefined;
    clearSavingStatus();
    if (result.status === 'staged') {
      if (fromDialog) closeArrange(true, !token.interrupted);
      return;
    }
    if (result.status === 'committed' || result.status === 'temporary' || result.status === 'unchanged') {
      const applied = result.status !== 'unchanged';
      if (!group && applied) onArrangeApplied(arrangePolicy);
      if (layoutStatus) {
        if (result.status === 'temporary') layoutStatus.textContent = 'Temporary layout — not saved. Export the current view before reloading.';
        else if (result.status === 'committed' && applied && !token.interrupted && !layoutFrozen) showTimedLayoutStatus('Layout saved.');
        else if (result.status === 'unchanged' && !token.interrupted && !layoutFrozen) showTimedLayoutStatus('Layout unchanged.');
        else if (layoutStatus.textContent === 'Layout saved.') layoutStatus.textContent = '';
      }
      if (fromDialog) closeArrange(applied, !token.interrupted);
      if (!group && applied) { emit('arrange-by-connections'); dispatch('arrange-by-connections'); }
      return;
    }
    // A retained page may finish a real commit, but not reopen an old prompt.
    if (token.interrupted || layoutFrozen) {
      if (fromDialog) closeArrange(false, false);
      return;
    }
    const message = result.status === 'conflict' ? 'Saved layout changed in another tab. Cancel, export this layout if needed, then reload.'
      : result.status === 'failed' ? `Layout not saved (${result.warning.code === 'limit' ? 'durable limit reached' : result.warning.code}).`
      : 'The layout changed before it could be saved. Try the operation again.';
    if (!fromDialog) {
      if (result.status === 'obsolete' || !arrangeDialog || root.querySelector('dialog[open]')) {
        if (layoutStatus) layoutStatus.textContent = message;
        return;
      }
      startLayoutDialog(group);
    }
    recovery = true;
    recoverable = result.status === 'failed' && result.warning.code !== 'invalid';
    setDialogBusy(false);
    if (arrangeConfirm) { arrangeConfirm.hidden = !recoverable; arrangeConfirm.textContent = 'Retry'; }
    if (arrangeTemporary) arrangeTemporary.hidden = !recoverable;
    if (arrangeStatus) arrangeStatus.textContent = message;
    if (fromDialog) arrangeCancel?.focus();
  };
  arrangeForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!arrangeDialog?.open || operation || layoutFrozen || arrangeDialogGeneration !== generation) return;
    const action = (event.submitter as HTMLButtonElement | null)?.value;
    if (action === 'cancel') { closeArrange(); return; }
    if (preparingArrange) return;
    const confirmed = action === 'confirm';
    const commit = groupRecovery?.commit ?? arrangeCommit;
    if (commit && (confirmed || action === 'temporary')) {
      if ((!recovery && confirmed) || recoverable) void runLayout(commit, !confirmed, groupRecovery, true);
      return;
    }
    const currentGeneration = arrangeDialogGeneration === generation;
    closeArrange();
    if (confirmed && realMode && currentGeneration && (arrangeValidation?.() ?? true)) {
      emit('arrange-by-connections');
      dispatch('arrange-by-connections');
    }
  }, listenerOptions);

  const hideStartup = () => {
    if (scrim) scrim.hidden = true;
    if (activity) activity.hidden = true;
    showActivityTooltip(false);
  };
  const activateStartup = () => {
    if (!realMode || suspended || released || lifetime.signal.aborted) return;
    if (showRequested) shell.release('show-now');
    else {
      const remaining = Math.max(0, previewDeadline - Date.now());
      if (remaining === 0) shell.release('deadline');
      else deadlineTimer = win.setTimeout(() => shell.release('deadline'), remaining);
    }
  };

  const shell: TopologyStartupShell = {
    isRealMode: realMode,
    previewDeadline,
    get showNowRequested() { return showRequested; },
    get released() { return released; },
    get releaseReason() { return releaseReason; },
    get generation() { return generation; },
    release(reason = 'local-connected') {
      if (!realMode || released || suspended || lifetime.signal.aborted) return;
      released = true;
      releaseReason = reason;
      const at = win.performance.now(); // Listeners may synchronously perform the first layout.
      if (deadlineTimer !== undefined) win.clearTimeout(deadlineTimer);
      if (showNow) showNow.hidden = true;
      if (reason === 'show-now') showRequested = true;
      if (!painted && lastCounts.discovered === 0 && !terminal && status) {
        status.textContent = reason === 'cache-ready' ? 'Preparing topology preview…' : 'Waiting for node data…';
      }
      if (painted || terminal) hideStartup();
      else if (activity) activity.hidden = false;
      if (reason === 'show-now') emit('show-now');
      emit('preview-release');
      for (const callback of releaseListeners) callback();
      if (standalone) win.dispatchEvent(new CustomEvent('topology-preview-release', { detail: { reason, generation, at } }));
    },
    painted(expectedGeneration = generation, source = 'live') {
      if (!realMode || suspended || lifetime.signal.aborted || expectedGeneration !== generation || painted) return false;
      painted = source;
      if (!released) shell.release(source === 'cache' ? 'cache-ready' : 'local-connected');
      hideStartup();
      if (!terminal && activity) activity.hidden = false;
      updateActivity();
      updateShortSummary();
      return true;
    },
    update(next) {
      if (!realMode || suspended || lifetime.signal.aborted) return;
      lastCounts = { ...next };
      updateActivity();
      updateShortSummary();
      if (released && !painted && !terminal && releaseReason !== 'cache-ready' && next.discovered === 0 && next.state === 'waiting' && status) {
        status.textContent = 'Waiting for node data…';
      }
      if (next.discovered > 0) shell.setControls({ showAll: next.shown < next.discovered, arrange: next.shown > 0 });
    },
    setAdmittedCount(count) {
      if (!realMode || suspended || lifetime.signal.aborted) return;
      // Once refresh has an accepted membership, scene reports cannot replace it.
      admittedCount = count;
      updateShortSummary();
    },
    setDiscoverySummary(summary) {
      if (!realMode || suspended || lifetime.signal.aborted) return;
      setDiscoverySummary(summary);
    },
    settled(result = {}) {
      if (!realMode || suspended || lifetime.signal.aborted) return;
      terminal = true;
      released = true;
      terminalOutcome = result.liveOutcome ?? (result.failed ? 'unavailable' : result.incomplete ? 'incomplete'
        : result.emptyConfirmed ? 'confirmed-empty' : 'settled');
      if (showNow) showNow.hidden = true;
      // A first draw, not the number of live discoveries, proves the canvas is usable.
      if (!painted && lastCounts.discovered === 0) {
        if (result.failed) {
          if (status) status.textContent = 'Discovery unavailable';
        } else if (result.incomplete) {
          if (status) status.textContent = 'No nodes found · coverage incomplete';
        } else if (result.emptyConfirmed) {
          if (status) status.textContent = 'No nodes found';
        } else {
          if (status) status.textContent = 'No usable node data';
        }
        if (scrim) scrim.hidden = false;
      } else {
        hideStartup();
      }
      if (activity) activity.hidden = true;
      showActivityTooltip(false);
      if (progressBar) progressBar.hidden = true;
      updateActivity();
      updateShortSummary();
    },
    setControls(options) {
      if (!realMode) return;
      if (showAll) showAll.hidden = !options.showAll;
      if (arrangeSplit) { arrangeSplit.hidden = !options.arrange; if (arrange) arrange.hidden = false; }
      else if (arrange) arrange.hidden = !options.arrange;
    },
    setArrangePreflight(callback, validate, canOpen) { arrangePreflight = callback; arrangeValidation = validate; canOpenArrange = canOpen; },
    setArrangeCommit(callback) { arrangeCommit = callback; },
    setArrangePolicy(policy) { arrangePolicy = policy; if (arrangePolicyPicker) arrangePolicyPicker.value = policy; },
    onArrangePolicy(callback) { onArrangePolicy = callback; },
    onArrangeApplied(callback) { onArrangeApplied = callback; },
    saveGroupLayout(commit, kind = 'group') {
      if (!realMode || operation || layoutFrozen || lifetime.signal.aborted || root.querySelector('dialog[open]')) return false;
      void runLayout(commit, false, { commit, kind });
      return true;
    },
    setLayoutFrozen(frozen) {
      layoutFrozen = frozen;
      if (!frozen) return;
      clearSavingStatus();
      clearTimedLayoutStatus();
      if (operation) operation.interrupted = true;
      else if (arrangeDialogGeneration !== undefined) closeArrange(false, false);
    },
    suspend() {
      if (suspended || lifetime.signal.aborted) return;
      suspended = true;
      win.clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
      summaryObserver?.disconnect();
      showActivityTooltip(false);
      shell.setLayoutFrozen(true);
      // An interrupted write still owns the lock until it settles. Remove the
      // modal from the top layer but leave its review state with that write.
      if (operation && arrangeDialog?.open) arrangeDialog.close();
    },
    resume() {
      if (!suspended || lifetime.signal.aborted) return;
      suspended = false;
      shell.setLayoutFrozen(false);
      observeSummary();
      activateStartup();
    },
    dispose() {
      if (lifetime.signal.aborted) return;
      shell.suspend();
      lifetime.abort();
      generation += 1;
      invalidateLayoutUI();
      listeners.clear();
      releaseListeners.clear();
      arrangePreflight = arrangeValidation = canOpenArrange = arrangeCommit = undefined;
      onArrangePolicy = onArrangeApplied = () => {};
    },
    setRendererError() {
      if (!realMode) return;
      terminal = true;
      released = true;
      terminalOutcome = 'renderer-unavailable';
      invalidateLayoutUI();
      hideStartup();
      if (status) status.textContent = 'Canvas rendering is unavailable.';
      updateShortSummary();
    },
    retain() {
      if (!realMode) return;
      generation += 1;
      invalidateLayoutUI();
      released = true;
      painted ??= 'live';
      terminal = false;
      hideStartup();
      if (showNow) showNow.hidden = true;
    },
    setGeneration() {
      generation += 1;
      admittedCount = undefined;
      invalidateLayoutUI();
      return generation;
    },
    on(action, callback) {
      const callbacks = listeners.get(action) ?? new Set();
      callbacks.add(callback);
      listeners.set(action, callbacks);
      return () => callbacks.delete(callback);
    },
    onRelease(callback) {
      releaseListeners.add(callback);
      return () => releaseListeners.delete(callback);
    }
  };
  if (realMode) {
    if (scrim) scrim.hidden = false;
    if (status) status.textContent = 'Discovering nodes…';
    if (progressBar) progressBar.hidden = false;
    if (showNow) showNow.hidden = false;
    if (activity) activity.hidden = true;
    shell.setControls({});
    updateActivity();
    updateShortSummary();
  }
  if (!realMode) hideStartup();
  else {
    if (standalone) doc.documentElement.dataset.topologyShellVisible = 'true';
    if (suspended) shell.setLayoutFrozen(true);
    else observeSummary();
    activateStartup();
  }
  return shell;
}

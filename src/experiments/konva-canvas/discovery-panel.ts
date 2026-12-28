import type { LocalGraph } from './local-graph';
import type { RemoteEnrichmentBatch, RemoteInventoryProgress } from './remote-enrichment';
import { glyph, iconButton } from './canvas-controls';
import type { RememberedHistoryWarning } from './remembered-map-model';
import { assignmentDiagnosticKey, type TopologyDiagnostics, type WiringSample } from './topology-diagnostics';
import { bindingRuntimeFault, discoveryOutcomeLabels, mapKeyGroups } from './topology-presentation';
import type { SceneCounts } from './scene-counts';
import { countScan, DiscoverySummaryModel, formatDiscoveryCount, scanIssue, scanOutcome, type DiscoverySummary, type ScanCounts, type ScanIssue, type ScanOutcome } from './discovery-summary';
import { createDiscoveryIssues, type DiscoveryFailureFilter, type DiscoveryFilterState, type DiscoveryIssueFilter } from './discovery-issues';
import '../../components/nodel-collapse';
import './discovery-panel.css';

type Counts = ScanCounts;
export type { DiscoveryIssueFilter, DiscoveryFailureFilter, DiscoveryFilterState } from './discovery-issues';
const emptyCounts = (): Counts => ({ admitted: 0, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 0 });
const unchangedOwners: ReadonlySet<string> = new Set();
const formatter = new Intl.NumberFormat();
const number = (value: number) => formatter.format(value);

function inventoryCaveat(inventory: RemoteInventoryProgress, checking: boolean): string[] {
  const caveats: string[] = [];
  if (inventory.state === 'pending') caveats.push(checking ? 'HTTP advertisement inventory is still being collected.' : 'HTTP advertisement inventory was not confirmed.');
  else if (inventory.state === 'failed') caveats.push('HTTP advertisement inventory could not be read; this is not a claim that nodes are unreachable.');
  else if (inventory.state === 'limited') caveats.push(`HTTP advertisement inventory is incomplete${inventory.reason ? ` (${inventory.reason})` : ''}; additional nodes may be missing.`);
  if (inventory.local === 'unknown') caveats.push('Local inventory is not yet confirmed.');
  else if (inventory.local === 'limited') caveats.push('Local inventory is incomplete; some local nodes may be missing.');
  if (inventory.discardedRows) caveats.push(`${number(inventory.discardedRows)} inventory row${inventory.discardedRows === 1 ? '' : 's'} discarded.`);
  if (inventory.omittedAdmissions) caveats.push(`${number(inventory.omittedAdmissions)} admission${inventory.omittedAdmissions === 1 ? '' : 's'} omitted by the discovery capacity limit.`);
  return caveats;
}

/** Attach a bounded, accessible explanation of the current local discovery. */
export function createDiscoveryPanel(root: HTMLElement, locate: (key: string) => boolean, options: { refreshEnabled?: boolean; healthEnabled?: boolean } = {}) {
  const doc = root.ownerDocument;
  const toggleElement = root.querySelector<HTMLButtonElement>('button[data-discovery-toggle]');
  const panelElement = root.querySelector<HTMLElement>('section[data-discovery-panel]');
  if (!toggleElement || !panelElement) throw new Error('Discovery panel requires its toggle and panel elements');
  const toggle = toggleElement;
  const panel = panelElement;
  const inventoryScope = panel.querySelector<HTMLElement>('[data-inventory-scope]');

  let counts: Counts = emptyCounts();
  let sceneCounts: SceneCounts | undefined;
  let batchCounts: RemoteEnrichmentBatch<LocalGraph>['counts'] = { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 };
  let latestInventory: RemoteInventoryProgress | undefined;
  let open = false;
  let settled = false;
  let disposed = false;
  let suspended = false;
  let diagnostics: TopologyDiagnostics | undefined;
  let refreshEnabled = options.refreshEnabled ?? true;
  let healthEnabled = options.healthEnabled ?? true;
  let paused = false;
  const summaryModel = new DiscoverySummaryModel();
  const summaryListeners = new Set<(summary: DiscoverySummary) => void>();
  let currentSummary: DiscoverySummary | undefined;
  let inspectFault: ((ownerKey: string, sample: WiringSample) => boolean) | undefined;
  let filterState: DiscoveryFilterState = { filter: 'all' };
  let ageTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribeDiagnostics: (() => void) | undefined;
  const results = new Map<string, ScanIssue>();
  const outcomes = new Map<string, ScanOutcome>();
  const localResultKeys = new Set<string>();
  const interruptedLookups = new Set<string>();
  let startupDestinations: RemoteEnrichmentBatch<LocalGraph>['uiDestinations'];
  const historyWarnings = new Map<string, RememberedHistoryWarning>();
  let summaryMembershipSource: ScanMembership | undefined;
  let summaryMembership: ReadonlySet<string> | undefined;
  const priorChildren = [...panel.childNodes];
  const priorToggleChildren = [...toggle.childNodes];
  const priorPanelId = panel.getAttribute('id');
  const priorToggleLabel = toggle.getAttribute('aria-label');
  const priorHint = toggle.getAttribute('data-hint');
  const priorHintFields = new Map(['data-hint-format', 'data-hint-nodes', 'data-hint-issues', 'data-hint-faults', 'data-hint-scope',
    'data-hint-inventory', 'data-hint-inventory-age', 'data-hint-pass-age', 'data-hint-warnings'].map(name => [name, toggle.getAttribute(name)]));
  const scanIndicator = doc.createElement('span');
  scanIndicator.className = 'discovery-toggle-count';
  scanIndicator.dataset.discoveryScanCount = '';
  scanIndicator.setAttribute('aria-hidden', 'true');
  scanIndicator.append(glyph('network'), doc.createElement('b'));
  const issueIndicator = doc.createElement('span');
  issueIndicator.className = 'discovery-toggle-count is-warning';
  issueIndicator.dataset.discoveryIssueCount = '';
  issueIndicator.setAttribute('aria-hidden', 'true');
  issueIndicator.append(glyph('warning'), doc.createElement('b'));
  const faultIndicator = doc.createElement('span');
  faultIndicator.className = 'discovery-toggle-count is-fault';
  faultIndicator.dataset.discoveryFaultCount = '';
  faultIndicator.setAttribute('aria-hidden', 'true');
  faultIndicator.append(glyph('binding-fault'), doc.createElement('b'));
  const shortSummary = toggle.querySelector<HTMLElement>('[data-topology-short-summary]');
  // The startup shell owns this legacy fallback until Discovery attaches. Once
  // mounted, the icon counts and the button label are the single presentation.
  shortSummary?.remove();
  toggle.replaceChildren(scanIndicator, issueIndicator, faultIndicator);
  toggle.dataset.discoveryMounted = '';

  const titleId = `discovery-panel-title-${Math.random().toString(36).slice(2)}`;
  const panelId = panel.id || `discovery-panel-${Math.random().toString(36).slice(2)}`;
  panel.id = panelId;
  const header = doc.createElement('header');
  header.className = 'discovery-panel-header';
  const title = doc.createElement('h2');
  title.id = titleId;
  title.textContent = 'Discovery details';
  title.tabIndex = -1;
  const infoButton = doc.createElement('button');
  infoButton.id = `${titleId}-info`;
  infoButton.className = 'nodel-button nodel-button-ghost';
  infoButton.dataset.discoveryInfoToggle = '';
  const infoHint = 'Inventory scope and check timing';
  iconButton(infoButton, 'info', 'Coverage & timing', infoHint);
  infoButton.setAttribute('aria-expanded', 'false');
  const closeButton = doc.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'discovery-close nodel-button nodel-button-ghost';
  iconButton(closeButton, 'close', 'Close discovery details', 'Close');
  const refresh = doc.createElement('button');
  refresh.type = 'button';
  refresh.className = 'nodel-button nodel-button-ghost discovery-refresh';
  refresh.dataset.refreshTopology = '';
  iconButton(refresh, 'refresh', 'Refresh topology', 'Refresh topology');
  const headerActions = doc.createElement('div');
  headerActions.className = 'discovery-panel-actions';
  headerActions.append(infoButton, refresh, closeButton);
  header.append(title, headerActions);

  const totals = doc.createElement('p');
  totals.className = 'discovery-total';
  totals.setAttribute('data-discovery-total', '');
  const mapStats = doc.createElement('table');
  mapStats.className = 'discovery-map-stats';
  mapStats.dataset.mapStats = '';
  const mapCaption = doc.createElement('caption'); mapCaption.textContent = 'On this map';
  if (inventoryScope) {
    if (!inventoryScope.id) inventoryScope.id = `discovery-inventory-scope-${Math.random().toString(36).slice(2)}`;
    mapStats.setAttribute('aria-describedby', inventoryScope.id);
  }
  const mapHead = doc.createElement('thead');
  const mapHeader = doc.createElement('tr');
  for (const label of ['', 'Current', 'Last known', 'Total']) {
    const th = doc.createElement('th'); th.scope = 'col'; th.textContent = label; mapHeader.append(th);
  }
  mapHead.append(mapHeader);
  const mapBody = doc.createElement('tbody');
  const mapRows = new Map<keyof SceneCounts, { row: HTMLTableRowElement; cells: HTMLTableCellElement[]; unavailable: HTMLTableCellElement }>();
  for (const [key, label] of [['nodes', 'Nodes'], ['connections', 'Connections']] as const) {
    const tr = doc.createElement('tr');
    const heading = doc.createElement('th'); heading.scope = 'row'; heading.textContent = label; tr.append(heading);
    const cells: HTMLTableCellElement[] = [];
    for (let index = 0; index < 3; index += 1) { const td = doc.createElement('td'); cells.push(td); tr.append(td); }
    const unavailable = doc.createElement('td'); unavailable.colSpan = 3; unavailable.textContent = 'Unavailable';
    mapRows.set(key, { row: tr, cells, unavailable }); mapBody.append(tr);
  }
  mapStats.append(mapCaption, mapHead, mapBody);
  const strip = doc.createElement('div');
  strip.className = 'discovery-strip';
  strip.setAttribute('data-discovery-strip', '');
  const inspectionBar = doc.createElement('div');
  inspectionBar.className = 'discovery-inspection';
  inspectionBar.dataset.discoveryInspection = '';
  inspectionBar.setAttribute('role', 'group');
  const inspectionTrack = doc.createElement('div');
  inspectionTrack.className = 'discovery-inspection-track';
  const pending = doc.createElement('span');
  pending.dataset.discoveryPending = '';
  pending.setAttribute('aria-hidden', 'true'); // The inspection group's name includes this count.
  inspectionTrack.append(strip, pending);
  const inventoryStatus = doc.createElement('p');
  inventoryStatus.className = 'discovery-inventory-status';
  inventoryStatus.dataset.discoveryInventoryStatus = '';
  inventoryStatus.textContent = 'Inventory unavailable';
  inventoryStatus.hidden = true;
  const inspectionRows = doc.createElement('div'); inspectionRows.className = 'discovery-inspection-rows';
  inspectionBar.append(inventoryStatus, inspectionTrack, inspectionRows);
  const scanTile = doc.createElement('div'); scanTile.className = 'discovery-result'; scanTile.dataset.scanResult = '';
  const scanTitle = doc.createElement('strong'); scanTitle.textContent = 'Inspected';
  const scanValue = doc.createElement('b'); scanValue.dataset.scanValue = '';
  scanTile.append(scanTitle, scanValue);
  const partialTile = doc.createElement('button'); partialTile.type = 'button'; partialTile.className = 'discovery-result is-action';
  partialTile.dataset.issueFilter = 'partial';
  const partialTitle = doc.createElement('strong'); partialTitle.textContent = 'Partial';
  const partialValue = doc.createElement('b'); partialValue.dataset.partialValue = '';
  partialTile.append(partialTitle, partialValue);
  const failedTile = doc.createElement('button'); failedTile.type = 'button'; failedTile.className = 'discovery-result is-action is-danger';
  failedTile.dataset.issueFilter = 'failed';
  const failedTitle = doc.createElement('strong'); failedTitle.textContent = 'Failed';
  const failedValue = doc.createElement('b'); failedValue.dataset.failedValue = '';
  failedTile.append(failedTitle, failedValue);
  inspectionRows.append(scanTile, partialTile, failedTile);
  const summaryControls = doc.createElement('div'); summaryControls.className = 'discovery-summary-controls';
  const issueFilterButtons = doc.createElement('div'); issueFilterButtons.className = 'discovery-issue-filters';
  issueFilterButtons.setAttribute('role', 'group'); issueFilterButtons.setAttribute('aria-label', 'Filter topology issues');
  for (const [value, label] of [['all', 'All'], ['discovery', 'Discovery'], ['bindings', 'Bindings']] as const) {
    const button = doc.createElement('button'); button.type = 'button'; button.className = 'nodel-button nodel-button-ghost';
    button.dataset.issueFilter = value; button.textContent = label; issueFilterButtons.append(button);
  }
  const clearFilter = doc.createElement('button'); clearFilter.type = 'button'; clearFilter.className = 'nodel-button nodel-button-ghost';
  clearFilter.dataset.clearIssueFilter = ''; clearFilter.textContent = 'Clear filter';
  summaryControls.append(issueFilterButtons, clearFilter);
  const failureBreakdown = doc.createElement('div'); failureBreakdown.className = 'discovery-failure-breakdown'; failureBreakdown.dataset.failureBreakdown = '';
  failureBreakdown.setAttribute('role', 'group');
  failureBreakdown.setAttribute('aria-label', 'Failed inspection breakdown');
  const failureButtons = new Map<DiscoveryFailureFilter, HTMLButtonElement>();
  const connectionRows = mapKeyGroups().find(group => group.title === 'Connections')?.rows;
  const healthTiles = doc.createElement('div'); healthTiles.className = 'discovery-health'; healthTiles.dataset.discoveryHealth = '';
  healthTiles.setAttribute('role', 'group');
  for (const [key, sampleKey] of [['wired', 'wired'], ['unconfirmed', 'unconfirmed'], ['faults', 'fault']] as const) {
    const row = connectionRows?.find(item => item.keys.includes(sampleKey));
    const tile = key === 'faults' ? doc.createElement('button') : doc.createElement('div');
    if (tile instanceof doc.defaultView!.HTMLButtonElement) { tile.type = 'button'; tile.dataset.issueFilter = 'bindings'; }
    tile.className = 'discovery-health-tile'; tile.dataset.healthTile = key;
    const value = doc.createElement('b'); value.dataset.healthValue = key;
    const name = doc.createElement('span'); name.className = 'discovery-health-label';
    const spec = row?.sample;
    if (spec?.shape === 'lines') {
      const sample = doc.createElement('span'); sample.className = 'discovery-wire-sample';
      sample.setAttribute('aria-hidden', 'true');
      for (const { kind, ink, pattern, opacity } of spec.lines) {
        const line = doc.createElement('span');
        line.className = `canvas-map-key-line canvas-map-key-line-${kind}`;
        line.dataset.wireInk = ink;
        line.style.borderBlockStartStyle = pattern;
        line.style.opacity = String(opacity);
        sample.append(line);
      }
      if (spec.faultMark) {
        const mark = doc.createElement('span'); mark.className = 'discovery-wire-fault'; mark.textContent = spec.faultMark;
        sample.append(mark);
      }
      name.append(sample);
    }
    const label = doc.createElement('span');
    label.textContent = key === 'faults' ? 'Faults' : row?.label ?? key;
    name.append(label);
    tile.append(name, value);
    healthTiles.append(tile);
  }
  const coverageDetails = doc.createElement('nodel-collapse');
  coverageDetails.className = 'discovery-info'; coverageDetails.dataset.discoveryInfo = '';
  const infoBody = doc.createElement('div'); infoBody.dataset.discoveryInfoBody = '';
  infoBody.id = `${titleId}-coverage`;
  infoBody.setAttribute('role', 'region');
  infoBody.setAttribute('aria-labelledby', infoButton.id);
  infoButton.setAttribute('aria-controls', infoBody.id);
  const scopeCopy = doc.createElement('p'); scopeCopy.textContent = 'HTTP advertisements only. Local inventory is reported separately; a referenced name is not proof of a remote HTTP host.';
  const timingCopy = doc.createElement('p'); timingCopy.dataset.discoveryTiming = '';
  const warningDetails = doc.createElement('nodel-collapse'); warningDetails.dataset.discoveryWarnings = ''; warningDetails.hidden = true;
  const warningSummary = 'Coverage warning'; warningDetails.setAttribute('label', warningSummary);
  const warningBody = doc.createElement('div'); warningBody.dataset.discoveryWarningBody = '';
  infoBody.append(totals, scopeCopy, timingCopy);
  if (inventoryScope) infoBody.append(inventoryScope);
  coverageDetails.append(infoBody);
  warningDetails.append(warningBody);
  const feedback = doc.createElement('p');
  feedback.className = 'discovery-feedback';
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  feedback.setAttribute('data-discovery-feedback', '');
  header.append(feedback);
  const clearFeedback = () => {
    feedback.textContent = '';
    if (feedback.parentElement !== header) header.append(feedback);
  };
  const hideHints = (within: Element) => root.dispatchEvent(new CustomEvent('canvas-hint-hide', { detail: within }));
  const issues = createDiscoveryIssues(panel, `${titleId}-issues`, {
    hideHints,
    fallbackFocus: () => filterState.filter === 'partial' ? partialTile : filterState.filter === 'failed' ? failedTile
      : issueFilterButtons.querySelector<HTMLButtonElement>(`[data-issue-filter="${filterState.filter}"]`) ?? title,
    owner: key => diagnostics?.owners.get(key),
    outcome: key => outcomes.get(key),
    result: key => results.get(key),
    locate(key, name) {
      if (locate(key)) { setOpen(false, false); return; }
      // No inspector to reveal the name. Keep the target compact and put the
      // selectable text in the scroll flow, never in the sticky header.
      const clipped = name.scrollWidth > name.clientWidth;
      name.closest('.discovery-issue-heading')?.after(feedback);
      feedback.textContent = 'Not on map yet; the node may be unavailable or deferred.';
      if (clipped) {
        const detail = doc.createElement('span');
        detail.dataset.issueFullName = '';
        detail.textContent = name.textContent;
        feedback.append(detail);
        name.scrollIntoView({ block: 'start' });
      }
    },
    inspect(key, identity) {
      clearFeedback();
      // The selected tuple may have changed since rendering or even since pointerdown.
      // Resolve against current accepted diagnostics without fetching or reacquiring a route.
      const owner = membership && !membership.has(key) ? undefined : diagnostics?.owners.get(key);
      const samples = owner?.samples.filter(sample => assignmentDiagnosticKey(sample) === identity);
      const sample = samples?.length === 1 ? samples[0] : undefined;
      if (!sample || !bindingRuntimeFault(sample)) feedback.textContent = 'Binding fault is no longer current.';
      else if (inspectFault?.(key, sample)) setOpen(false, false);
      else feedback.textContent = 'Binding is not available to inspect on this map yet.';
    }
  });
  const dashboardControls = doc.createElement('div'); dashboardControls.className = 'discovery-check-controls';
  const backgroundLabel = doc.createElement('label'); backgroundLabel.className = 'discovery-background';
  const backgroundToggle = doc.createElement('input'); backgroundToggle.type = 'checkbox'; backgroundToggle.dataset.backgroundChecks = '';
  backgroundToggle.setAttribute('role', 'switch');
  const switchTrack = doc.createElement('span'); switchTrack.className = 'discovery-switch-track'; switchTrack.setAttribute('aria-hidden', 'true');
  backgroundLabel.append(backgroundToggle, switchTrack, doc.createTextNode('Background checks'));
  const times = doc.createElement('span'); times.className = 'discovery-check-times';
  const timeLabels = doc.createElement('span');
  times.append(glyph('clock'), timeLabels);
  dashboardControls.append(backgroundLabel, times);
  const diagnosticsSummary = doc.createElement('p'); diagnosticsSummary.className = 'discovery-diagnostics-summary'; diagnosticsSummary.dataset.diagnosticsSummary = '';
  infoBody.append(diagnosticsSummary);
  panel.setAttribute('aria-labelledby', titleId);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.classList.add('discovery-panel');
  const mapDisclosure = doc.createElement('nodel-collapse'); mapDisclosure.dataset.mapDisclosure = '';
  mapDisclosure.setAttribute('label', 'On this map');
  const mapHelp = doc.createElement('p'); mapHelp.className = 'discovery-map-help';
  mapHelp.textContent = 'Only nodes and connections already shown are counted. A current connection is not necessarily wired.';
  mapDisclosure.append(mapStats, mapHelp);
  panel.replaceChildren(header, coverageDetails, dashboardControls, inspectionBar, healthTiles, warningDetails, summaryControls, failureBreakdown,
    issues.section, issues.pager, mapDisclosure);
  panel.hidden = true;

  type ScanMembership = ReadonlyMap<string, unknown> | ReadonlySet<string>;
  let membership: ScanMembership | undefined;
  const inventoryUnavailable = () => latestInventory?.state === 'failed' && latestInventory.local === 'unknown';
  const refreshInProgress = () => refreshEnabled && !!diagnostics?.scanning && !paused;
  const checking = () => !settled || refreshInProgress();
  const inventoryLimited = () => latestInventory?.state === 'limited' || latestInventory?.state === 'failed' ||
    latestInventory?.local === 'limited' || (settled && (!latestInventory || latestInventory.state === 'pending' || latestInventory.local === 'unknown'));
  const coverageLimited = () => counts.pending > 0 || historyWarnings.size > 0 || inventoryLimited() ||
    (refreshEnabled && !!diagnostics && !diagnostics.complete);
  const publishSummary = (changedKeys?: ReadonlySet<string>, scanChanged = true) => {
    if (summaryMembershipSource !== membership) {
      summaryMembershipSource = membership;
      summaryMembership = membership ? new Set(membership.keys()) : undefined;
    }
    currentSummary = summaryModel.update({ scan: counts, membership: summaryMembership, outcomes, changedKeys, scanChanged,
      owners: diagnostics?.owners ?? new Map(), scanIssues: results.values(),
      health: { refreshEnabled, enabled: healthEnabled && (diagnostics?.healthEnabled ?? true), scanning: diagnostics?.scanning ?? false,
        // The health summary handles loading until an eligible assignment is
        // known. A first pass need not finish before accepted evidence is usable.
        paused, available: !inventoryUnavailable() && !!diagnostics } });
    for (const listener of summaryListeners) listener(currentSummary);
  };
  const issueCount = () => {
    if (membership) return currentSummary?.issues.filter(row => row.discovery).length ?? 0;
    return Math.max(results.size, batchCounts.partial + batchCounts.unsuccessful - Math.min(interruptedLookups.size, batchCounts.lookupFailed));
  };
  function toggleCounts() {
    return { nodes: counts.admitted, discoveryIssues: currentSummary?.issues.filter(row => row.discovery).length ?? issueCount(), faults: currentSummary?.health.faults ?? 0 };
  }
  function toggleCountLabels({ nodes, discoveryIssues, faults }: ReturnType<typeof toggleCounts>) {
    return [!nodes && inventoryUnavailable() ? 'Inventory unavailable' : `${number(nodes)} ${nodes === 1 ? 'node' : 'nodes'}`,
      discoveryIssues ? `${number(discoveryIssues)} discovery or inspection ${discoveryIssues === 1 ? 'issue' : 'issues'}` : '',
      faults ? `${number(faults)} faulty ${faults === 1 ? 'binding' : 'bindings'}` : ''].filter(Boolean);
  }
  function renderScanSummary() {
    const totals = toggleCounts();
    const { nodes, discoveryIssues, faults } = totals;
    scanIndicator.querySelector('b')!.textContent = formatDiscoveryCount(nodes);
    issueIndicator.querySelector('b')!.textContent = formatDiscoveryCount(discoveryIssues);
    faultIndicator.querySelector('b')!.textContent = formatDiscoveryCount(faults);
    issueIndicator.hidden = discoveryIssues === 0;
    faultIndicator.hidden = faults === 0;
    const limited = coverageLimited();
    scanIndicator.dataset.coverage = limited ? 'limited' : 'complete';
    const busy = refreshInProgress();
    scanIndicator.dataset.busy = String(busy);
    toggle.setAttribute('aria-busy', String(busy));
    const labels = toggleCountLabels(totals);
    renderToggleHint(labels);
    if (limited && (nodes || !inventoryUnavailable())) labels.splice(1, 0, 'coverage limited');
    if (busy) labels.push('refresh in progress');
    toggle.setAttribute('aria-label', `Discovery details: ${labels.join(', ')}`);
    if (open) renderTotals();
  }
  function renderTotals() {
    const map = sceneCounts ? `${number(sceneCounts.nodes.total)} on map` : 'Map unavailable';
    const label = !counts.admitted && inventoryUnavailable() ? 'Inventory unavailable'
      : `${map} · ${number(counts.admitted)} in scan · ${number(counts.local)} local · ${number(counts.admitted - counts.local)} other`;
    if (totals.textContent !== label) totals.textContent = label;
  }
  function renderToggleHint(labels = toggleCountLabels(toggleCounts())) {
    const totals = toggleCounts();
    const healthMode = currentSummary?.health.mode;
    const modeHint = !refreshEnabled ? 'Refresh disabled.'
      : !healthEnabled || healthMode === 'health-disabled' ? 'Binding health checks disabled.'
        : healthMode === 'unavailable' ? 'Binding health unavailable.'
          : healthMode === 'no-eligible-bindings' ? 'No eligible bindings to check.'
            : healthMode === 'loading' ? 'Binding checks loading.' : '';
    const inventoryState = latestInventory?.state ?? 'pending';
    const inventoryLabel = inventoryState === 'pending' && !checking() ? 'not confirmed' : inventoryState;
    const ages = diagnostics ? `Last inventory ${age(diagnostics.lastInventory)}; last pass ${age(diagnostics.lastPass)}.` : '';
    const warnings = [
      modeHint,
      refreshInProgress() ? 'Refresh in progress' : '',
      coverageLimited() ? 'Coverage incomplete' : '',
      historyWarnings.size ? 'Saved history has warnings' : ''
    ].filter(Boolean).join(' · ');
    const hint = [
      `${labels.join(', ')}.`, 'HTTP advertisements only.', `HTTP inventory ${inventoryLabel}.`, ages, modeHint,
      refreshInProgress() ? 'Background refresh in progress.' : '',
      coverageLimited() ? 'Coverage is incomplete.' : '',
      historyWarnings.size ? 'Saved history has coverage warnings.' : ''
    ].filter(Boolean).join(' ');
    if (toggle.dataset.hint !== hint) {
      toggle.dataset.hint = hint;
      toggle.dataset.hintFormat = 'discovery';
      toggle.dataset.hintNodes = labels[0];
      toggle.dataset.hintIssues = totals.discoveryIssues ? `${number(totals.discoveryIssues)} ${totals.discoveryIssues === 1 ? 'warning' : 'warnings'}` : '';
      toggle.dataset.hintFaults = totals.faults ? `${number(totals.faults)} faulty ${totals.faults === 1 ? 'binding' : 'bindings'}` : '';
      toggle.dataset.hintScope = 'HTTP advertisements';
      toggle.dataset.hintInventory = inventoryLabel;
      toggle.dataset.hintInventoryAge = diagnostics ? age(diagnostics.lastInventory) : '—';
      toggle.dataset.hintPassAge = diagnostics ? age(diagnostics.lastPass) : '—';
      toggle.dataset.hintWarnings = warnings;
      root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: toggle }));
    }
  }
  const historyWarningText = (warning: RememberedHistoryWarning) => ({
    'card-not-cacheable': 'Some nodes could not be saved on this device. They may be missing next time.',
    'assignment-not-cacheable': 'Some bindings could not be saved on this device. They may be missing next time.',
    'owner-limited': 'Some binding lists exceeded the scan limit. Saved connections may be out of date.',
    'scan-limited': 'The scan skipped some entries. The saved map may be incomplete.'
  }[warning.reason]);
  const setOpen = (value: boolean, restoreFocus: boolean) => {
    if (value === open || (value && (suspended || disposed))) return;
    if (value) hideHints(toggle);
    else hideHints(panel);
    open = value;
    panel.hidden = !value;
    toggle.setAttribute('aria-expanded', String(value));
    if (value) {
      render();
      renderSceneCounts();
      clearFeedback();
      // On narrow sheets the title scrolls away with the content.
      title.focus();
      ageTimer = setInterval(() => {
        renderToggleHint();
        renderTiming();
      }, 30_000);
      root.addEventListener('keydown', onKeyDown);
      doc.addEventListener('pointerdown', onOutside, true);
    } else {
      if (ageTimer !== undefined) clearInterval(ageTimer);
      ageTimer = undefined;
      root.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('pointerdown', onOutside, true);
      if (restoreFocus) toggle.focus({ preventScroll: true });
    }
    root.dispatchEvent(new CustomEvent('canvas-discovery-panel-toggle', { detail: { open: value } }));
  };

  const age = (timestamp: number | undefined) => {
    if (timestamp === undefined) return 'not yet';
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    const amount = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m`
      : seconds < 86_400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86_400)}d`;
    return `${amount} ago`;
  };
  function renderTiming() {
    const model = diagnostics;
    const inventory = age(model?.lastInventory), pass = age(model?.lastPass);
    timeLabels.textContent = `Inventory ${inventory} · Pass ${pass}`;
    timingCopy.textContent = `Last qualifying inventory ${inventory} · Last finished pass ${pass}${model?.complete ? ' · complete' : ' · incomplete'}. A finished pass is not necessarily successful.`;
    const summary = currentSummary;
    diagnosticsSummary.textContent = model && summary ? [model.scanning ? 'Refreshing' : model.complete ? 'Pass complete' : 'Pass incomplete',
      `Inventory ${inventory}`, `Full pass ${pass}`, `Binding checks ${number(summary.coverage.checked)}/${number(summary.health.eligible)}`,
      `Lost nodes ${number(summary.coverage.lost)}`].join(' · ') : '';
  }

  function render(reconcileIssues = true, preserveFocus = true, changedKeys?: ReadonlySet<string>) {
    const pendingLabel = counts.pending && !checking() ? 'Not inspected' : 'Pending';
    const categories = [
      ['Inspected', counts.read, 'read'], ['Partial', counts.partial, 'partial'],
      ['Unreachable', counts.unreachable, 'unreachable'], ['No advertised route', counts.noRoute, 'no-route'],
      ['Invalid data', counts.invalid, 'invalid'], ['Unresolved', counts.unresolved, 'unresolved'],
      ['Lookup failed', counts.lookupFailed, 'lookup-failed'], [pendingLabel, counts.pending, 'pending']
    ] as const;
    const present = categories.filter(([, count]) => count > 0);
    const failedCount = counts.unreachable + counts.noRoute + counts.invalid + counts.unresolved + counts.lookupFailed;
    const description = present.map(([label, count]) => `${label.toLowerCase()} ${number(count)}`).join(' · ');
    const unavailable = !counts.admitted && inventoryUnavailable();
    const totalLabel = unavailable ? 'Inventory unavailable' : `${number(counts.admitted)} ${counts.admitted === 1 ? 'node' : 'nodes'}`;
    const limitation = historyWarnings.size ? 'Saved history incomplete' : unavailable ? totalLabel : 'Inventory incomplete';
    const hint = [description, (historyWarnings.size > 0 || inventoryLimited()) && limitation].filter(Boolean).join(' · ');
    toggle.dataset.issueHint = hint;
    renderScanSummary();
    if (!open) return;
    inventoryStatus.hidden = !inventoryUnavailable();
    strip.replaceChildren();
    for (const [, count, kind] of present) {
      const segment = doc.createElement('span');
      segment.className = `discovery-segment is-${kind}`;
      segment.style.flex = `${count} 1 0`;
      segment.setAttribute('aria-hidden', 'true');
      strip.append(segment);
    }
    strip.setAttribute('aria-label', unavailable ? totalLabel
      : present.length ? `Node categories: ${present.map(([label, count]) => `${label} ${number(count)}`).join(', ')}` : 'No nodes');
    scanValue.textContent = number(counts.read);
    partialValue.textContent = number(counts.partial);
    failedValue.textContent = number(failedCount);
    pending.hidden = counts.pending === 0;
    pending.textContent = counts.pending ? `${number(counts.pending)} ${pendingLabel.toLowerCase()}` : '';
    inspectionBar.setAttribute('aria-label', `Inspection results: ${number(counts.read)} inspected, ${number(counts.partial)} partial, ${number(failedCount)} failed, ${number(counts.pending)} ${pendingLabel.toLowerCase()}`);
    failureBreakdown.hidden = filterState.filter !== 'failed' || (!failedCount && !filterState.failureReason);
    for (const [reason, label, count] of [
      ['noRoute', 'No route', counts.noRoute], ['unreachable', 'Unreachable', counts.unreachable], ['invalid', 'Invalid data', counts.invalid],
      ['unresolved', 'Blocked / unresolved', counts.unresolved], ['lookupFailed', 'Lookup failed', counts.lookupFailed]
    ] as const) {
      let button = failureButtons.get(reason);
      if (!button) {
        if (!count && filterState.failureReason !== reason) continue;
        button = doc.createElement('button'); button.type = 'button'; button.className = 'nodel-button nodel-button-ghost';
        button.dataset.failureReason = reason;
        failureButtons.set(reason, button);
        failureBreakdown.append(button);
      }
      const selected = filterState.filter === 'failed' && filterState.failureReason === reason;
      if (!count && !selected && doc.activeElement === button) failedTile.focus({ preventScroll: true });
      button.hidden = !count && !selected;
      const caption = `${label} ${number(count)}`;
      if (button.textContent !== caption) button.textContent = caption;
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-issue-filter]')) {
      const value = button.dataset.issueFilter as DiscoveryIssueFilter;
      button.setAttribute('aria-pressed', String(filterState.filter === value));
    }
    if (filterState.filter === 'all' && doc.activeElement === clearFilter) issueFilterButtons.querySelector('button')?.focus({ preventScroll: true });
    clearFilter.hidden = filterState.filter === 'all';
    const healthMode = currentSummary?.health.mode ?? 'loading';
    const healthUnavailable = ['loading', 'refresh-disabled', 'health-disabled', 'unavailable', 'no-eligible-bindings'].includes(healthMode);
    healthTiles.querySelector<HTMLElement>('[data-health-value="wired"]')!.textContent = healthUnavailable ? '—' : number(currentSummary?.health.wired ?? 0);
    healthTiles.querySelector<HTMLElement>('[data-health-value="unconfirmed"]')!.textContent = healthUnavailable ? '—' : number(currentSummary?.health.unconfirmed ?? 0);
    healthTiles.querySelector<HTMLElement>('[data-health-value="faults"]')!.textContent = healthUnavailable ? '—' : number(currentSummary?.health.faults ?? 0);
    healthTiles.dataset.mode = healthMode;
    healthTiles.setAttribute('aria-label', currentSummary?.health.mode === 'available'
      ? `Binding health: ${number(currentSummary.health.wired)} wired, ${number(currentSummary.health.unconfirmed)} unconfirmed, ${number(currentSummary.health.faults)} faults`
      : `Binding health ${currentSummary?.health.mode ?? 'loading'}; totals may be unavailable`);
    dashboardControls.hidden = !refreshEnabled;
    if ((!refreshEnabled || !diagnostics) && doc.activeElement === backgroundToggle) infoButton.focus({ preventScroll: true });
    backgroundToggle.disabled = !refreshEnabled || !diagnostics;
    backgroundToggle.checked = !!diagnostics?.background;
    // Native disabled prevents new gestures, but would blur an already focused
    // refresh button. Keep that control focused and block its activation below.
    refresh.disabled = !refreshEnabled || !diagnostics || (diagnostics.scanning && doc.activeElement !== refresh);
    refresh.setAttribute('aria-disabled', String(refresh.disabled || !!diagnostics?.scanning));
    refresh.setAttribute('aria-label', diagnostics?.scanning ? 'Refreshing topology' : 'Refresh topology');
    refresh.setAttribute('aria-busy', String(!!diagnostics?.scanning));
    renderTiming();
    const warningItems = [...historyWarnings.values()].map(historyWarningText).concat(inventoryCaveat(latestInventory ?? { state: 'pending', coverage: 'HTTP advertisements only', local: 'unknown', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 }, checking()));
    if (!warningItems.length && !warningDetails.hidden) {
      hideHints(warningDetails);
      if (warningDetails.contains(doc.activeElement)) infoButton.focus({ preventScroll: true });
    }
    warningBody.replaceChildren(...warningItems.map(text => { const p = doc.createElement('p'); p.textContent = text; return p; }));
    warningDetails.hidden = warningItems.length === 0;
    warningDetails.setAttribute('label', warningItems.length ? `Coverage warning · ${warningItems.length}` : warningSummary);

    renderIssues(reconcileIssues, preserveFocus, changedKeys);
  }

  function renderIssues(reconcile = true, preserveFocus = true, changedKeys?: ReadonlySet<string>) {
    const message = inventoryUnavailable() ? 'The scan could not confirm which nodes are present.'
      : checking() ? 'Still checking. More issues may appear.'
        : coverageLimited() ? 'No matching issues in the available evidence; coverage is incomplete.'
          : filterState.filter !== 'all' ? 'No issues match this filter.'
            : !counts.admitted ? 'No known issues. No nodes to inspect.' : 'No known discovery or binding issues.';
    if (reconcile) issues.render(currentSummary, filterState, message, preserveFocus, changedKeys);
    else issues.updateEmptyMessage(message);
    if (!panel.contains(feedback)) clearFeedback();
  }

  function renderSceneCounts() {
    for (const [key, row] of mapRows) {
      const values = sceneCounts?.[key];
      if (!values) {
        row.cells.forEach((cell) => cell.remove());
        if (row.unavailable.parentElement !== row.row) row.row.append(row.unavailable);
        continue;
      }
      row.unavailable.remove();
      row.cells.forEach((cell, index) => {
        if (cell.parentElement !== row.row) row.row.append(cell);
        const value = index === 0 ? values.current : index === 1 ? values.lastKnown : values.total;
        const text = number(value);
        if (cell.textContent !== text) cell.textContent = text;
      });
    }
  }

  const onToggle = () => setOpen(!open, false);
  const refreshClosedHint = () => { if (!open && !suspended && !disposed) renderToggleHint(); };
  const onTogglePointerOver = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && !(event.relatedTarget instanceof doc.defaultView!.Node && toggle.contains(event.relatedTarget))) refreshClosedHint();
  };
  // A tab can regain window focus without a new focusin on its focused button.
  const onWindowFocus = () => { if (doc.activeElement === toggle) refreshClosedHint(); };
  const onClose = () => setOpen(false, true);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open || event.defaultPrevented || event.repeat || event.isComposing || !(event.target instanceof Node)) return;
    if (panel.getAttribute('aria-modal') === 'true' || root.querySelector('dialog[open]')) return;
    if (!panel.contains(event.target) && !toggle.contains(event.target)) return;
    event.preventDefault();
    setOpen(false, true);
  };
  const onOutside = (event: Event) => {
    if (open && event.target instanceof Node && !panel.contains(event.target) && !toggle.contains(event.target) &&
      !(event.target instanceof doc.defaultView!.Element && event.target.closest('.canvas-map-key-trigger, .canvas-map-key-panel'))) setOpen(false, false);
  };
  const onClick = (event: Event) => {
    const target = event.target;
    if (!open || suspended || disposed || event.defaultPrevented || !(target instanceof doc.defaultView!.Element) || !panel.contains(target)) return;
    if (infoButton.contains(target)) {
      const expanded = coverageDetails.toggleAttribute('open');
      infoButton.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        infoButton.removeAttribute('data-hint');
        root.dispatchEvent(new CustomEvent('canvas-hint-update', { detail: infoButton }));
        // The header can be activated while scrolled past the in-flow help.
        panel.scrollTop = 0;
      } else infoButton.dataset.hint = infoHint;
      return;
    }
    const filterButton = target.closest<HTMLButtonElement>('[data-issue-filter]');
    if (filterButton) {
      const filter = filterButton.dataset.issueFilter as DiscoveryIssueFilter;
      setFilter({ filter });
      return;
    }
    const reasonButton = target.closest<HTMLButtonElement>('[data-failure-reason]');
    if (reasonButton) {
      if (!reasonButton.hidden) setFilter({ filter: 'failed', failureReason: reasonButton.dataset.failureReason as DiscoveryFailureFilter });
      return;
    }
    if (target.closest('[data-clear-issue-filter]')) { setFilter({ filter: 'all' }); return; }
    if (target.closest('[data-refresh-topology]')) {
      // A disabled native control can't start a gesture. If an already queued
      // intent reaches it (e.g. during startup attachment), let the coordinator
      // coalesce it. The focused aria-disabled control must not start an intent.
      if (refreshEnabled && diagnostics && (!diagnostics.scanning || refresh.disabled)) {
        diagnostics.refresh();
        clearFeedback();
      }
      return;
    }
    issues.click(event, target, () => { clearFeedback(); renderIssues(true, false); });
  };
  function setFilter(next: DiscoveryFilterState) {
    if (disposed || suspended || (filterState.filter === next.filter && filterState.failureReason === next.failureReason)) return;
    if (open && failureBreakdown.contains(doc.activeElement) && next.filter !== 'failed') failedTile.focus({ preventScroll: true });
    filterState = { ...next };
    issues.resetPage();
    if (open) { clearFeedback(); render(true, false); }
  }
  const onBackgroundChange = () => {
    if (open && !suspended && !disposed && refreshEnabled) diagnostics?.setBackground(backgroundToggle.checked);
  };
  function stopDiagnostics() {
    const stop = unsubscribeDiagnostics;
    unsubscribeDiagnostics = undefined;
    stop?.();
  }
  function startDiagnostics() {
    const model = diagnostics;
    if (!model || suspended || disposed) return;
    let listening = true;
    const stop = model.subscribe(changedKeys => {
      if (!listening || suspended || disposed || diagnostics !== model) return;
      publishSummary(changedKeys, false);
      render(changedKeys.size > 0, true, changedKeys);
    });
    unsubscribeDiagnostics = () => { listening = false; stop(); };
  }
  backgroundToggle.addEventListener('change', onBackgroundChange);
  toggle.addEventListener('click', onToggle);
  toggle.addEventListener('focusin', refreshClosedHint);
  toggle.addEventListener('pointerover', onTogglePointerOver);
  doc.defaultView?.addEventListener('focus', onWindowFocus);
  closeButton.addEventListener('click', onClose);
  panel.addEventListener('click', onClick);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', panelId);
  renderSceneCounts();
  render();

  return {
    bindDiagnostics(model: TopologyDiagnostics, inspect: (ownerKey: string, sample: WiringSample) => boolean) {
      if (disposed) return;
      stopDiagnostics();
      diagnostics = model;
      inspectFault = inspect;
      if (suspended) return;
      startDiagnostics();
      publishSummary();
      render();
    },
    update(nextGraph: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>, currentKeys?: ScanMembership,
      currentOutcomes?: ReadonlyMap<string, ScanOutcome>, currentLocals?: ReadonlyMap<string, string> | ReadonlySet<string>) {
      if (disposed) return;
      // The scheduler's navigation view is stable within a startup scan. An
      // attachment replay has no view; a replacement scan supplies a new one.
      const replacedStartup = !currentKeys && batch.uiDestinations && batch.uiDestinations !== startupDestinations;
      if (!currentKeys && batch.uiDestinations) startupDestinations = batch.uiDestinations;
      if (membership !== currentKeys || batch.refresh || replacedStartup) {
        outcomes.clear(); results.clear(); interruptedLookups.clear(); localResultKeys.clear();
      }
      membership = currentKeys;
      latestInventory = batch.inventory;
      batchCounts = batch.counts;
      if (currentOutcomes) {
        outcomes.clear();
        for (const [key, outcome] of currentOutcomes) outcomes.set(key, outcome);
      }
      for (const result of batch.results) {
        const { key, id } = result.owner;
        if (!currentKeys) {
          if (result.outcome !== 'cutoff' && result.source === 'local') localResultKeys.add(key);
          if (result.outcome === 'unsuccessful' && result.reason === 'lookup-interrupted') interruptedLookups.add(key);
          else interruptedLookups.delete(key);
        }
        if (batch.refresh && !(currentKeys?.has(key) ?? nextGraph.nodes.has(id))) continue;
        const outcome = currentOutcomes ? currentOutcomes.get(key) ?? 'pending' : scanOutcome(result);
        if (!currentOutcomes) outcomes.set(key, outcome);
        if (outcome === 'read' || outcome === 'pending') { results.delete(key); continue; }
        const summary = scanIssue(result, discoveryOutcomeLabels);
        if (summary) results.set(key, summary);
        else results.delete(key);
      }
      if (batch.finish === 'complete') settled = true;
      counts = countScan({ graph: nextGraph, membership, localMembers: currentLocals, outcomes, localResultKeys,
        interruptedLookups: interruptedLookups.size, batch: batchCounts });
      // A layout transaction may replay already accepted startup evidence while
      // suspended. Keep it for resume without touching the DOM or subscribers.
      if (suspended) return;
      publishSummary(unchangedOwners);
      render();
    },
    updateScene(next: SceneCounts | undefined) {
      if (disposed) return;
      sceneCounts = next;
      if (!open || suspended) return;
      renderTotals();
      renderSceneCounts();
    },
    updateHistoryWarnings(warnings: readonly RememberedHistoryWarning[]) {
      if (disposed) return;
      for (const warning of warnings) historyWarnings.set(warning.reason, warning);
      if (!suspended) render(false);
    },
    setModes(modes: { refreshEnabled: boolean; healthEnabled: boolean; paused?: boolean }) {
      if (disposed) return;
      refreshEnabled = modes.refreshEnabled;
      healthEnabled = modes.healthEnabled;
      if (modes.paused !== undefined) paused = modes.paused;
      if (!suspended) {
        publishSummary(unchangedOwners, false);
        render(false);
      }
    },
    getSummary() { return currentSummary; },
    getFilterState() { return filterState; },
    setFilterState: setFilter,
    subscribeSummary(listener: (summary: DiscoverySummary) => void) {
      if (disposed) return () => undefined;
      summaryListeners.add(listener);
      if (currentSummary) listener(currentSummary);
      return () => { summaryListeners.delete(listener); };
    },
    settle() { if (!disposed) { settled = true; if (!suspended) render(false); } },
    close() { if (!disposed && open) setOpen(false, true); },
    suspend() {
      if (disposed || suspended) return;
      suspended = true;
      paused = true;
      setOpen(false, false);
      hideHints(toggle);
      stopDiagnostics();
    },
    resume() {
      if (disposed || !suspended) return;
      suspended = false;
      paused = false;
      startDiagnostics();
      publishSummary();
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      setOpen(false, false);
      hideHints(toggle);
      toggle.removeEventListener('click', onToggle);
      toggle.removeEventListener('focusin', refreshClosedHint);
      toggle.removeEventListener('pointerover', onTogglePointerOver);
      doc.defaultView?.removeEventListener('focus', onWindowFocus);
      closeButton.removeEventListener('click', onClose);
      panel.removeEventListener('click', onClick);
      backgroundToggle.removeEventListener('change', onBackgroundChange);
      stopDiagnostics();
      summaryListeners.clear();
      panel.replaceChildren(...priorChildren);
      panel.classList.remove('discovery-panel');
      panel.hidden = true;
      panel.removeAttribute('aria-labelledby');
      panel.removeAttribute('role');
      panel.removeAttribute('aria-modal');
      if (priorPanelId === null) panel.removeAttribute('id'); else panel.setAttribute('id', priorPanelId);
      toggle.setAttribute('aria-expanded', 'false');
      if (priorToggleLabel === null) toggle.removeAttribute('aria-label'); else toggle.setAttribute('aria-label', priorToggleLabel);
      if (priorHint === null) toggle.removeAttribute('data-hint'); else toggle.setAttribute('data-hint', priorHint);
      for (const [name, value] of priorHintFields) if (value === null) toggle.removeAttribute(name); else toggle.setAttribute(name, value);
      toggle.removeAttribute('aria-controls');
      delete toggle.dataset.discoveryMounted;
      toggle.replaceChildren(...priorToggleChildren);
    }
  };
}

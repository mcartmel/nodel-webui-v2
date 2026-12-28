import type { LocalGraph } from './local-graph';
import type { RemoteEnrichmentBatch, RemoteEnrichmentResult, RemoteInventoryProgress } from './remote-enrichment';
import { glyph, iconButton } from './canvas-controls';
import type { RememberedHistoryWarning } from './remembered-map-model';
import { presenceLabels, type OwnerDiagnostics, type TopologyDiagnostics, type WiringSample } from './topology-diagnostics';
import { addressReasonLabel, addressStateLabel, bindingRuntimeFault, discoveryOutcomeLabels } from './topology-presentation';
import { localGraphNodeId } from './local-graph';
import type { SceneCounts } from './scene-counts';
import './discovery-panel.css';

const pageSize = 12;

type Counts = {
  admitted: number;
  local: number;
  read: number;
  partial: number;
  unreachable: number;
  noRoute: number;
  invalid: number;
  unresolved: number;
  lookupFailed: number;
  pending: number;
};

type AffectedResult = { readonly key: string; readonly name: string; readonly reason: string };
const emptyCounts = (): Counts => ({ admitted: 0, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 0 });
const formatter = new Intl.NumberFormat();
const number = (value: number) => formatter.format(value);
function resultCategory(result: RemoteEnrichmentResult<LocalGraph>): keyof Pick<Counts, 'read' | 'partial' | 'unreachable' | 'noRoute' | 'invalid' | 'unresolved' | 'lookupFailed' | 'pending'> {
  if (result.outcome === 'read') return 'read';
  if (result.outcome === 'partial') return 'partial';
  if (result.outcome === 'cutoff') return 'pending';
  if (result.outcome !== 'unsuccessful') return 'unresolved';
  switch (result.reason) {
    case 'timeout': case 'transport': return 'unreachable';
    case 'no-route': return 'noRoute';
    case 'policy-blocked': return 'unresolved';
    case 'invalid-data': case 'prepare-failed': case 'lookup-invalid-data': case 'lookup-limited': return 'invalid';
    case 'lookup-timeout': case 'lookup-transport': case 'lookup-interrupted': return 'lookupFailed';
    default: return 'unresolved';
  }
}
function resultSummary(result: RemoteEnrichmentResult<LocalGraph>): AffectedResult | undefined {
  if (result.outcome === 'read') return undefined;
  let reason: string;
  if (result.outcome === 'partial') reason = discoveryOutcomeLabels.partial;
  else if (result.outcome === 'cutoff') reason = discoveryOutcomeLabels.cutoff;
  else if (result.outcome === 'unsuccessful') switch (result.reason) {
    case 'timeout': case 'transport': reason = discoveryOutcomeLabels.unreachable; break;
    case 'no-route': reason = discoveryOutcomeLabels['no-route']; break;
    case 'policy-blocked': reason = discoveryOutcomeLabels['route-blocked']; break;
    case 'invalid-data': case 'prepare-failed': case 'lookup-invalid-data': case 'lookup-limited': reason = discoveryOutcomeLabels.invalid; break;
    case 'lookup-timeout': case 'lookup-transport': case 'lookup-interrupted': reason = discoveryOutcomeLabels['lookup-failed']; break;
    default: reason = discoveryOutcomeLabels.failed;
  }
  else return undefined;
  return { key: result.owner.key, name: result.owner.name, reason };
}

function inventoryCaveat(inventory: RemoteInventoryProgress): string[] {
  const caveats: string[] = [];
  if (inventory.state === 'pending') caveats.push('HTTP advertisement inventory is still being collected.');
  else if (inventory.state === 'failed') caveats.push('HTTP advertisement inventory could not be read; this is not a claim that nodes are unreachable.');
  else if (inventory.state === 'limited') caveats.push(`HTTP advertisement inventory is incomplete${inventory.reason ? ` (${inventory.reason})` : ''}; additional nodes may be missing.`);
  if (inventory.local === 'unknown') caveats.push('Local inventory is not yet confirmed.');
  else if (inventory.local === 'limited') caveats.push('Local inventory is incomplete; some local nodes may be missing.');
  if (inventory.discardedRows) caveats.push(`${number(inventory.discardedRows)} inventory row${inventory.discardedRows === 1 ? '' : 's'} discarded.`);
  if (inventory.omittedAdmissions) caveats.push(`${number(inventory.omittedAdmissions)} admission${inventory.omittedAdmissions === 1 ? '' : 's'} omitted by the discovery capacity limit.`);
  return caveats;
}

/** Attach a bounded, accessible explanation of the current local discovery. */
export function createDiscoveryPanel(root: HTMLElement, locate: (key: string) => boolean) {
  const doc = root.ownerDocument;
  const toggleElement = root.querySelector<HTMLButtonElement>('button[data-discovery-toggle]');
  const panelElement = root.querySelector<HTMLElement>('section[data-discovery-panel]');
  if (!toggleElement || !panelElement) throw new Error('Discovery panel requires its toggle and panel elements');
  const toggle = toggleElement;
  const panel = panelElement;
  const inventoryScope = panel.querySelector<HTMLElement>('[data-inventory-scope]');

  let counts = emptyCounts();
  let sceneCounts: SceneCounts | undefined;
  let batchCounts: RemoteEnrichmentBatch<LocalGraph>['counts'] = { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 };
  let latestInventory: RemoteInventoryProgress | undefined;
  let graph: LocalGraph | undefined;
  let open = false;
  let settled = false;
  let page = 0;
  let disposed = false;
  let diagnostics: TopologyDiagnostics | undefined;
  let inspectFault: ((ownerKey: string, sample: WiringSample) => boolean) | undefined;
  let diagnosticsPage = 0;
  let ageTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribeDiagnostics: (() => void) | undefined;
  const results = new Map<string, AffectedResult>();
  const outcomes = new Map<string, keyof Pick<Counts, 'read' | 'partial' | 'unreachable' | 'noRoute' | 'invalid' | 'unresolved' | 'lookupFailed' | 'pending'>>();
  const localResultKeys = new Set<string>();
  const historyWarnings = new Map<string, RememberedHistoryWarning>();
  const priorChildren = [...panel.childNodes];
  const priorPanelId = panel.getAttribute('id');
  const priorToggleLabel = toggle.getAttribute('aria-label');
  const priorHint = toggle.getAttribute('data-hint');
  const indicator = doc.createElement('span');
  indicator.className = 'discovery-toggle-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  const toggleGlyph = glyph('info');
  toggle.append(indicator, toggleGlyph);

  const titleId = `discovery-panel-title-${Math.random().toString(36).slice(2)}`;
  const panelId = panel.id || `discovery-panel-${Math.random().toString(36).slice(2)}`;
  panel.id = panelId;
  const header = doc.createElement('header');
  header.className = 'discovery-panel-header';
  const title = doc.createElement('h2');
  title.id = titleId;
  title.textContent = 'Discovery details';
  title.tabIndex = -1;
  const closeButton = doc.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'discovery-close nodel-button nodel-button-ghost';
  iconButton(closeButton, 'close', 'Close discovery details', 'Close');
  const refresh = doc.createElement('button');
  refresh.type = 'button';
  refresh.className = 'nodel-button nodel-button-ghost discovery-refresh';
  refresh.dataset.refreshTopology = '';
  refresh.setAttribute('aria-label', 'Refresh topology');
  refresh.append(glyph('undo'));
  header.append(title, refresh, closeButton);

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
  strip.setAttribute('role', 'img');
  strip.setAttribute('data-discovery-strip', '');
  const legend = doc.createElement('ul');
  legend.className = 'discovery-legend';
  legend.setAttribute('data-discovery-legend', '');
  const caveats = doc.createElement('div');
  caveats.className = 'discovery-caveats';
  caveats.setAttribute('data-discovery-caveats', '');
  caveats.setAttribute('aria-label', 'Inventory caveats');
  const listTitle = doc.createElement('h3');
  listTitle.textContent = 'Affected nodes';
  const list = doc.createElement('ul');
  list.className = 'discovery-nodes';
  list.setAttribute('data-discovery-nodes', '');
  const empty = doc.createElement('p');
  empty.className = 'discovery-empty';
  empty.setAttribute('data-discovery-empty', '');
  empty.textContent = 'No remote nodes are currently in this discovery.';
  const pagination = doc.createElement('nav');
  pagination.className = 'discovery-pagination';
  pagination.setAttribute('aria-label', 'Affected node pages');
  pagination.setAttribute('data-discovery-pagination', '');
  const previous = doc.createElement('button');
  previous.type = 'button';
  previous.className = 'nodel-button nodel-button-ghost';
  iconButton(previous, 'previous', 'Previous page', 'Previous page');
  previous.setAttribute('data-discovery-previous', '');
  const pageLabel = doc.createElement('span');
  pageLabel.setAttribute('aria-live', 'polite');
  pageLabel.setAttribute('data-discovery-page', '');
  const next = doc.createElement('button');
  next.type = 'button';
  next.className = 'nodel-button nodel-button-ghost';
  iconButton(next, 'next', 'Next page', 'Next page');
  next.setAttribute('data-discovery-next', '');
  pagination.append(previous, pageLabel, next);
  const feedback = doc.createElement('p');
  feedback.className = 'discovery-feedback';
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  feedback.setAttribute('data-discovery-feedback', '');
  const diagnosticsSection = doc.createElement('section');
  diagnosticsSection.className = 'discovery-diagnostics';
  diagnosticsSection.dataset.topologyDiagnostics = '';
  const diagnosticsTitle = doc.createElement('h3'); diagnosticsTitle.textContent = 'Topology status';
  const backgroundLabel = doc.createElement('label'); backgroundLabel.className = 'discovery-background';
  const backgroundToggle = doc.createElement('input'); backgroundToggle.type = 'checkbox'; backgroundToggle.dataset.backgroundChecks = '';
  backgroundLabel.append(backgroundToggle, doc.createTextNode(' Background checks'));
  const diagnosticsSummary = doc.createElement('p'); diagnosticsSummary.className = 'discovery-diagnostics-summary'; diagnosticsSummary.dataset.diagnosticsSummary = '';
  const diagnosticsList = doc.createElement('ul'); diagnosticsList.className = 'discovery-nodes discovery-diagnostics-list'; diagnosticsList.dataset.diagnosticsList = '';
  const diagnosticsEmpty = doc.createElement('p'); diagnosticsEmpty.className = 'discovery-empty'; diagnosticsEmpty.textContent = 'No current discovery or binding issues.'; diagnosticsEmpty.dataset.diagnosticsEmpty = '';
  const diagnosticsPagination = doc.createElement('nav'); diagnosticsPagination.className = 'discovery-pagination discovery-diagnostics-pagination';
  diagnosticsPagination.setAttribute('aria-label', 'Topology issue pages');
  const diagnosticsPrevious = doc.createElement('button'); diagnosticsPrevious.type = 'button'; diagnosticsPrevious.className = 'nodel-button nodel-button-ghost'; diagnosticsPrevious.textContent = 'Previous'; diagnosticsPrevious.dataset.diagnosticsPrevious = '';
  const diagnosticsPageLabel = doc.createElement('span'); diagnosticsPageLabel.setAttribute('aria-live', 'polite'); diagnosticsPageLabel.dataset.diagnosticsPage = '';
  const diagnosticsNext = doc.createElement('button'); diagnosticsNext.type = 'button'; diagnosticsNext.className = 'nodel-button nodel-button-ghost'; diagnosticsNext.textContent = 'Next'; diagnosticsNext.dataset.diagnosticsNext = '';
  diagnosticsPagination.append(diagnosticsPrevious, diagnosticsPageLabel, diagnosticsNext);
  diagnosticsSection.append(diagnosticsTitle, backgroundLabel, diagnosticsSummary, diagnosticsList, diagnosticsEmpty, diagnosticsPagination);
  panel.setAttribute('aria-labelledby', titleId);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.classList.add('discovery-panel');
  panel.replaceChildren(...(inventoryScope ? [inventoryScope] : []), header, mapStats, totals, strip, legend, caveats, diagnosticsSection, listTitle, list, empty, pagination, feedback);
  panel.hidden = true;

  type ScanMembership = ReadonlyMap<string, unknown> | ReadonlySet<string>;
  let membership: ScanMembership | undefined;
  const buildCounts = (current: LocalGraph, membership: ScanMembership | undefined): Counts => {
    const nextCounts = emptyCounts();
    nextCounts.admitted = membership?.size ?? current.nodes.size;
    let referenced = 0;
    let scheduledLocal = 0;
    for (const node of current.nodes.values()) {
      if (membership && !membership.has(node.key)) continue;
      if (node.origin === 'local') nextCounts.local += 1;
      else if (node.origin === 'referenced') referenced += 1;
      if (node.origin === 'local' && (node.bindingsRead === 'unread' || localResultKeys.has(node.key))) scheduledLocal += 1;
      if (membership) {
        const category = outcomes.get(node.key) ?? (node.inspectionState === 'read' ? 'read'
          : node.inspectionState === 'partial' ? 'partial' : node.inspectionState === 'failed' ? 'unreachable'
            : node.lookupState === 'no-route' ? 'noRoute' : node.lookupState === 'invalid' ? 'invalid'
              : node.lookupState === 'failed' ? 'lookupFailed' : node.lookupState === 'blocked' ? 'unresolved'
                : node.inspectionState === 'cutoff' || node.lookupState === 'pending' || node.inspectionState === 'not-inspected' ? 'pending' : undefined);
        if (category) nextCounts[category] += 1;
      }
    }
    const expectedOwners = referenced + scheduledLocal;
    if (!membership) {
      nextCounts.read = batchCounts.read;
      nextCounts.partial = batchCounts.partial;
      nextCounts.unreachable = batchCounts.unreachable;
      nextCounts.noRoute = batchCounts.noRoute;
      nextCounts.invalid = batchCounts.invalid;
      nextCounts.unresolved = batchCounts.unresolved;
      nextCounts.lookupFailed = batchCounts.lookupFailed;
      nextCounts.pending = batchCounts.pending + Math.max(0, expectedOwners - batchCounts.total);
    } else {
      const completed = nextCounts.read + nextCounts.partial + nextCounts.unreachable + nextCounts.noRoute + nextCounts.invalid + nextCounts.unresolved + nextCounts.lookupFailed;
      nextCounts.pending = Math.max(nextCounts.pending, Math.max(0, expectedOwners - completed));
    }
    return nextCounts;
  };

  const issueCount = () => batchCounts.partial + batchCounts.unsuccessful;
  const issueLabel = (total: number) => `${number(total)} ${total === 1 ? 'issue' : 'issues'}`;
  function renderScanSummary() {
    const unavailable = !counts.admitted && latestInventory?.state === 'failed' && latestInventory.local === 'unknown';
    const totalLabel = unavailable ? 'Inventory unavailable' : `${number(counts.admitted)} ${counts.admitted === 1 ? 'node' : 'nodes'}`;
    const hint = toggle.dataset.hint ?? 'Discovery details';
    const map = sceneCounts ? `${number(sceneCounts.nodes.total)} on map` : 'Map unavailable';
    const issues = issueCount();
    toggle.setAttribute('aria-label', unavailable ? `Discovery details: ${totalLabel}`
      : `Discovery details: ${map}, ${totalLabel}${issues ? `, ${issueLabel(issues)}` : ''}${hint === totalLabel ? '' : `. ${hint}`}`);
    if (open) totals.textContent = unavailable ? totalLabel : `${map} · ${number(counts.admitted)} admitted · ${number(counts.local)} local`;
  }
  const historyWarningText = (warning: RememberedHistoryWarning) => ({
    'card-not-cacheable': 'Some nodes could not be saved on this device. They may be missing next time.',
    'assignment-not-cacheable': 'Some bindings could not be saved on this device. They may be missing next time.',
    'owner-limited': 'Some binding lists exceeded the scan limit. Saved connections may be out of date.',
    'scan-limited': 'The scan skipped some entries. The saved map may be incomplete.'
  }[warning.reason]);
  const setOpen = (value: boolean, restoreFocus: boolean) => {
    open = value;
    panel.hidden = !value;
    toggle.setAttribute('aria-expanded', String(value));
    if (value) {
      render();
      feedback.textContent = '';
      title.focus({ preventScroll: true });
      if (ageTimer !== undefined) clearInterval(ageTimer);
      ageTimer = setInterval(() => { if (open && !disposed) render(); }, 30_000);
    } else {
      if (ageTimer !== undefined) clearInterval(ageTimer);
      ageTimer = undefined;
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
  const sampleIdentity = (sample: WiringSample) => JSON.stringify([sample.kind, sample.alias, sample.targetKey, sample.endpoint]);
  const presenceText = (owner: OwnerDiagnostics, savedOnly = false) => owner.presence ? presenceLabels[owner.presence]
        : owner.unavailable ? 'Inspection unavailable'
          : savedOnly ? 'Last confirmed discovery (saved)' : owner.checking ? 'Discovery check in progress' : '';
  const addressText = (owner: OwnerDiagnostics) => {
    const address = owner.address;
    if (!address) return '';
    return `${addressStateLabel(address.state)} · ${addressReasonLabel(address.reason)}${address.selected ? ` · selected ${address.selected}` : ''}${address.checkedAt !== undefined ? ` · checked ${age(address.checkedAt)}` : ''}`;
  };
  function renderDiagnostics() {
    const active = doc.activeElement instanceof doc.defaultView!.HTMLElement ? doc.activeElement : undefined;
    const activeOwner = active?.dataset.inspectOwner ?? active?.dataset.locateOwner;
    const activeIdentity = active?.dataset.inspectIdentity;
    const model = diagnostics;
    diagnosticsSection.hidden = !model;
    if (!model) return;
    backgroundToggle.checked = model.background;
    refresh.disabled = model.scanning;
    refresh.setAttribute('aria-label', model.scanning ? 'Refreshing topology' : 'Refresh topology');
    refresh.setAttribute('aria-busy', String(model.scanning));
    const eligible = [...model.owners.values()].reduce((sum, owner) => sum + owner.eligible, 0);
    const checked = [...model.owners.values()].reduce((sum, owner) => sum + owner.samples.length, 0);
    const faultCount = [...model.owners.values()].reduce((sum, owner) => sum + owner.samples.filter(bindingRuntimeFault).length, 0);
    const lostCount = [...model.owners.values()].filter((owner) => owner.presence === 'lost').length;
    diagnosticsSummary.textContent = [model.scanning ? 'Refreshing' : model.complete ? 'Pass complete' : 'Pass incomplete', `Inventory ${age(model.lastInventory)}`, `Full pass ${age(model.lastPass)}`, `Binding checks ${number(checked)}/${number(eligible)}`, `Lost nodes ${number(lostCount)}`, `Binding faults ${number(faultCount)}`].join(' · ');
    const rows: { id: string; key: string; owner: OwnerDiagnostics; sample?: WiringSample; text: string }[] = [];
    for (const [key, owner] of model.owners) {
      const current = membership ? membership.has(key) : !!graph?.nodes.has(localGraphNodeId(key));
      const savedOnly = !current && owner.lastConfirmedAt !== undefined && !owner.presence;
      if (!results.has(key) && (owner.presence || owner.unavailable || owner.checking || owner.address || savedOnly)) {
        rows.push({ id: `presence:${key}`, key, owner, text: [presenceText(owner, savedOnly), addressText(owner)].filter(Boolean).join(' · ') });
      }
      for (const sample of owner.samples) if (bindingRuntimeFault(sample)) rows.push({ id: `fault:${key}:${sampleIdentity(sample)}`, key, owner, sample, text: `${sample.kind} ${sample.alias}: ${sample.reason || sample.state}` });
    }
    rows.sort((a, b) => a.owner.name.localeCompare(b.owner.name) || a.key.localeCompare(b.key) || Number(!!a.sample) - Number(!!b.sample) || (a.sample?.alias ?? '').localeCompare(b.sample?.alias ?? ''));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    diagnosticsPage = Math.min(diagnosticsPage, pages - 1);
    diagnosticsEmpty.hidden = rows.length > 0;
    diagnosticsList.hidden = rows.length === 0;
    diagnosticsPagination.hidden = rows.length <= pageSize;
    diagnosticsPageLabel.textContent = `Page ${diagnosticsPage + 1} of ${pages}`;
    diagnosticsPrevious.disabled = diagnosticsPage === 0;
    diagnosticsNext.disabled = diagnosticsPage >= pages - 1;
    const visibleRows = rows.slice(diagnosticsPage * pageSize, (diagnosticsPage + 1) * pageSize);
    const oldRows = new Map([...diagnosticsList.children].map((child) => [(child as HTMLElement).dataset.diagnosticRow ?? '', child as HTMLLIElement]));
    const kept = new Set<string>();
    visibleRows.forEach((row, index) => {
      let li = oldRows.get(row.id);
      if (!li) {
        li = doc.createElement('li');
        li.dataset.diagnosticRow = row.id;
        const text = doc.createElement('div'); text.className = 'discovery-node-text';
        const name = doc.createElement('strong'); name.dataset.diagnosticName = '';
        const reason = doc.createElement('span'); reason.dataset.diagnosticReason = '';
        text.append(name, reason);
        const actions = doc.createElement('div'); actions.className = 'discovery-diagnostic-actions';
        li.append(text, actions);
      }
      kept.add(row.id);
      li.dataset.ownerKey = row.key;
      const name = li.querySelector<HTMLElement>('[data-diagnostic-name]')!;
      if (name.textContent !== row.owner.name) name.textContent = row.owner.name;
      const reason = li.querySelector<HTMLElement>('[data-diagnostic-reason]')!;
      const reasonText = row.sample
        ? `${row.text} · checked ${age(row.sample.checkedAt)}`
        : [row.text, row.owner.lastConfirmedAt !== undefined ? `confirmed ${age(row.owner.lastConfirmedAt)}` : '', `attempt ${age(row.owner.lastAttempt)}`, `checked ${age(row.owner.lastRead)}`].filter(Boolean).join(' · ');
      if (reason.textContent !== reasonText) reason.textContent = reasonText;
      const actions = li.querySelector<HTMLElement>('.discovery-diagnostic-actions')!;
      const buttonSelector = row.sample ? '[data-inspect-owner]' : '[data-locate-owner]';
      let button = actions.querySelector<HTMLButtonElement>(buttonSelector);
      if (!button) {
        button = doc.createElement('button'); button.type = 'button'; button.className = 'nodel-button nodel-button-ghost';
        actions.replaceChildren(button);
      }
      if (row.sample) {
        button.textContent = 'Inspect'; button.dataset.inspectOwner = row.key;
        button.dataset.inspectIdentity = sampleIdentity(row.sample); button.dataset.inspectAlias = row.sample.alias;
        button.dataset.inspectKind = row.sample.kind; button.dataset.discoveryControl = 'inspect';
        button.setAttribute('aria-label', `Inspect ${row.sample.kind} binding ${row.sample.alias} on ${row.owner.name}`);
      } else {
        button.textContent = 'Locate'; button.dataset.locateOwner = row.key; button.dataset.discoveryControl = 'locate';
        button.setAttribute('aria-label', `Locate ${row.owner.name}`);
      }
      if (diagnosticsList.children[index] !== li) diagnosticsList.insertBefore(li, diagnosticsList.children[index] ?? null);
    });
    for (const [id, row] of oldRows) if (!kept.has(id)) row.remove();
    if (open && activeOwner) {
      const target = activeIdentity
        ? [...diagnosticsList.querySelectorAll<HTMLElement>('[data-inspect-owner]')]
          .find((button) => button.dataset.inspectOwner === activeOwner && button.dataset.inspectIdentity === activeIdentity)
        : [...diagnosticsList.querySelectorAll<HTMLElement>('[data-locate-owner]')]
          .find((button) => button.dataset.locateOwner === activeOwner);
      target?.focus({ preventScroll: true });
    }
  }

  function render() {
    const issueTotal = issueCount();
    const limited = historyWarnings.size > 0 || (latestInventory && (latestInventory.state === 'failed' || latestInventory.state === 'limited' || latestInventory.local === 'limited' || (settled && latestInventory.local === 'unknown')));
    indicator.textContent = issueTotal ? issueLabel(issueTotal) : limited ? 'Limited scan' : !settled ? 'Checking…' : '';
    indicator.classList.toggle('has-issues', issueTotal > 0 || !!limited);
    const categories = [
      ['Inspected', counts.read, 'read'], ['Partial', counts.partial, 'partial'],
      ['Unreachable', counts.unreachable, 'unreachable'], ['No advertised route', counts.noRoute, 'no-route'],
      ['Invalid data', counts.invalid, 'invalid'], ['Unresolved', counts.unresolved, 'unresolved'],
      ['Lookup failed', counts.lookupFailed, 'lookup-failed'], ['Pending', counts.pending, 'pending']
    ] as const;
    const present = categories.filter(([, count]) => count > 0);
    const description = present.map(([label, count]) => `${label.toLowerCase()} ${number(count)}`).join(' · ');
    const unavailable = !counts.admitted && latestInventory?.state === 'failed' && latestInventory.local === 'unknown';
    const totalLabel = unavailable ? 'Inventory unavailable' : `${number(counts.admitted)} ${counts.admitted === 1 ? 'node' : 'nodes'}`;
    const limitation = historyWarnings.size ? 'Saved history incomplete' : unavailable ? totalLabel : 'Inventory incomplete';
    const hint = [description, limited && limitation].filter(Boolean).join(' · ') || 'Discovery details';
    toggle.dataset.hint = hint;
    toggle.setAttribute('aria-label', `${totalLabel}; ${hint}`);
    renderScanSummary();
    if (!open) return;
    empty.textContent = unavailable ? 'The scan could not confirm which nodes are present.'
      : !counts.admitted ? 'No remote nodes to inspect.' : settled ? 'No individual inspection issues.' : 'No issues reported so far.';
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
    const legendItems = [...legend.children] as HTMLLIElement[];
    for (let i = 0; i < Math.max(legendItems.length, present.length); i += 1) {
      const item = legendItems[i];
      const entry = present[i];
      if (!entry) { item?.remove(); continue; }
      const [label, count, kind] = entry;
      if (item) {
        item.dataset.kind = kind;
        item.textContent = `${label}: ${number(count)}`;
      } else {
        const li = doc.createElement('li');
        li.dataset.kind = kind;
        li.textContent = `${label}: ${number(count)}`;
        legend.append(li);
      }
    }
    const warningItems = [...historyWarnings.values()].map(historyWarningText).concat(inventoryCaveat(latestInventory ?? { state: 'pending', coverage: 'HTTP advertisements only', local: 'unknown', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 }));
    caveats.replaceChildren();
    for (const text of warningItems) {
      const p = doc.createElement('p');
      p.textContent = text;
      caveats.append(p);
    }
    caveats.hidden = caveats.childElementCount === 0;

    const affected = [...results.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    const pages = Math.max(1, Math.ceil(affected.length / pageSize));
    page = Math.min(page, pages - 1);
    const currentRows = affected.slice(page * pageSize, (page + 1) * pageSize);
    const oldItems = new Map([...list.children].map((element) => [(element as HTMLElement).dataset.ownerKey ?? '', element as HTMLLIElement]));
    const rows = currentRows.map((owner) => {
      let li = oldItems.get(owner.key);
      if (!li) {
        li = doc.createElement('li');
        li.dataset.ownerKey = owner.key;
        const text = doc.createElement('div');
        text.className = 'discovery-node-text';
        const name = doc.createElement('strong');
        name.dataset.nodeName = '';
        const reason = doc.createElement('span');
        reason.dataset.nodeReason = '';
        const locateButton = doc.createElement('button');
        locateButton.type = 'button';
        locateButton.className = 'nodel-button nodel-button-ghost';
        locateButton.dataset.locateOwner = owner.key;
        locateButton.append(glyph('locate'));
        text.append(name, reason);
        li.append(text, locateButton);
      }
      li.querySelector<HTMLElement>('[data-node-name]')!.textContent = owner.name;
      const diagnostic = diagnostics?.owners.get(owner.key);
      const detail = diagnostic ? [diagnostic.address ? addressText(diagnostic) : owner.reason, presenceText(diagnostic), `last confirmed ${age(diagnostic.lastConfirmedAt)}`,
        `last attempt ${age(diagnostic.lastAttempt)}`, diagnostic.samples.filter(bindingRuntimeFault).length ? `${number(diagnostic.samples.filter(bindingRuntimeFault).length)} binding faults` : '',
        diagnostic.unavailable ? 'inspection unavailable' : '', diagnostic.checking ? 'checking' : '']
        .filter(Boolean).join(' · ') : owner.reason;
      const reason = li.querySelector<HTMLElement>('[data-node-reason]')!;
      reason.textContent = detail;
      const locateButton = li.querySelector<HTMLButtonElement>('[data-locate-owner]')!;
      locateButton.dataset.locateOwner = owner.key;
      locateButton.setAttribute('aria-label', `Locate ${owner.name}`);
      locateButton.dataset.hint = `Locate ${owner.name}`;
      return li;
    });
    const focusedOwner = doc.activeElement instanceof doc.defaultView!.HTMLElement
      ? doc.activeElement.closest<HTMLElement>('[data-owner-key]')?.dataset.ownerKey : undefined;
    const focusedAlias = doc.activeElement instanceof doc.defaultView!.HTMLElement && doc.activeElement.dataset.inspectOwner
      ? doc.activeElement.dataset.inspectAlias : undefined;
    list.replaceChildren(...rows);
    if (focusedOwner) {
      const row = rows.find((item) => item.dataset.ownerKey === focusedOwner);
      const focusedInspect = focusedAlias ? [...(row?.querySelectorAll<HTMLButtonElement>('[data-inspect-owner]') ?? [])]
        .find((button) => button.dataset.inspectAlias === focusedAlias) : undefined;
      (focusedInspect ?? row?.querySelector<HTMLButtonElement>('[data-locate-owner]'))?.focus({ preventScroll: true });
    }
    list.hidden = rows.length === 0;
    empty.hidden = rows.length > 0;
    listTitle.hidden = rows.length === 0;
    pagination.hidden = affected.length <= pageSize;
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
    pageLabel.textContent = `Page ${page + 1} of ${pages}`;
    toggle.setAttribute('aria-controls', panelId);
    renderDiagnostics();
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
  const onClose = () => setOpen(false, true);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open || event.defaultPrevented || !(event.target instanceof Node)) return;
    if (panel.getAttribute('aria-modal') === 'true') return;
    if (!panel.contains(event.target) && !toggle.contains(event.target)) return;
    setOpen(false, true);
  };
  const onOutside = (event: Event) => {
    if (open && event.target instanceof Node && !panel.contains(event.target) && !toggle.contains(event.target) &&
      !(event.target instanceof doc.defaultView!.Element && event.target.closest('.canvas-map-key-trigger, .canvas-map-key-panel'))) setOpen(false, false);
  };
  const onClick = (event: Event) => {
    const target = event.target;
    if (!(target instanceof doc.defaultView!.Element)) return;
    if (target.closest('[data-refresh-topology]')) { diagnostics?.refresh(); feedback.textContent = ''; return; }
    if (target.closest('[data-diagnostics-previous]')) { diagnosticsPage = Math.max(0, diagnosticsPage - 1); render(); return; }
    if (target.closest('[data-diagnostics-next]')) { diagnosticsPage += 1; render(); return; }
    const inspect = target.closest<HTMLButtonElement>('[data-inspect-owner]');
    if (inspect) {
      const ownerKey = inspect.dataset.inspectOwner;
      const owner = diagnostics?.owners.get(ownerKey ?? '');
      const identity = inspect.dataset.inspectIdentity;
      const sample = identity ? owner?.samples.find((item) => item.fault && sampleIdentity(item) === identity) : undefined;
      if (ownerKey && sample && bindingRuntimeFault(sample)) {
        feedback.textContent = inspectFault?.(ownerKey, sample) ? '' : 'Binding is no longer available';
        if (!feedback.textContent) setOpen(false, false);
      }
      return;
    }
    const button = target.closest<HTMLButtonElement>('[data-locate-owner]');
    if (!button) return;
    const key = button.dataset.locateOwner;
    if (!key) return;
    feedback.textContent = locate(key) ? '' : 'Not on map yet';
    if (!feedback.textContent) setOpen(false, false);
  };
  const onBackgroundChange = () => diagnostics?.setBackground(backgroundToggle.checked);
  backgroundToggle.addEventListener('change', onBackgroundChange);
  toggle.addEventListener('click', onToggle);
  closeButton.addEventListener('click', onClose);
  previous.addEventListener('click', () => { page = Math.max(0, page - 1); render(); });
  next.addEventListener('click', () => { page += 1; render(); });
  panel.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerdown', onOutside, true);
  toggle.setAttribute('aria-expanded', 'false');
  renderSceneCounts();
  render();

  return {
    bindDiagnostics(model: TopologyDiagnostics, inspect: (ownerKey: string, sample: WiringSample) => boolean) {
      unsubscribeDiagnostics?.();
      diagnostics = model;
      inspectFault = inspect;
      unsubscribeDiagnostics = model.subscribe(() => render());
      render();
    },
    update(nextGraph: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>, currentKeys?: ScanMembership) {
      if (disposed) return;
      graph = nextGraph;
      membership = currentKeys;
      latestInventory = batch.inventory;
      batchCounts = batch.counts;
      if (batch.refresh) { results.clear(); outcomes.clear(); }
      for (const result of batch.results) {
        if (result.outcome !== 'cutoff' && result.source === 'local') localResultKeys.add(result.owner.key);
        if (batch.refresh && !(currentKeys?.has(result.owner.key) ?? nextGraph.nodes.has(result.owner.id))) continue;
        outcomes.set(result.owner.key, resultCategory(result));
        if (result.outcome === 'read') { results.delete(result.owner.key); continue; }
        const summary = resultSummary(result);
        if (summary) results.set(result.owner.key, summary);
      }
      if (batch.finish === 'complete') settled = true;
      counts = buildCounts(nextGraph, membership);
      render();
    },
    updateScene(next: SceneCounts | undefined) {
      if (disposed) return;
      sceneCounts = next;
      renderScanSummary();
      renderSceneCounts();
    },
    updateHistoryWarnings(warnings: readonly RememberedHistoryWarning[]) {
      if (disposed) return;
      for (const warning of warnings) historyWarnings.set(warning.reason, warning);
      render();
    },
    settle() { if (!disposed) { settled = true; render(); } },
    close() { if (!disposed && open) setOpen(false, true); },
    dispose() {
      if (disposed) return;
      disposed = true;
      toggle.removeEventListener('click', onToggle);
      closeButton.removeEventListener('click', onClose);
      panel.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('pointerdown', onOutside, true);
      backgroundToggle.removeEventListener('change', onBackgroundChange);
      if (ageTimer !== undefined) clearInterval(ageTimer);
      unsubscribeDiagnostics?.();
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
      toggle.removeAttribute('aria-controls');
      indicator.remove();
      toggleGlyph.remove();
    }
  };
}

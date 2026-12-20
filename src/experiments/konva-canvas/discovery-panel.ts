import type { LocalGraph } from './local-graph';
import type { RemoteEnrichmentBatch, RemoteEnrichmentResult, RemoteInventoryProgress } from './remote-enrichment';
import { glyph, iconButton } from './canvas-controls';
import type { RememberedHistoryWarning } from './remembered-map-model';
import './discovery-panel.css';

const pageSize = 12;

type Counts = {
  total: number;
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
const emptyCounts = (): Counts => ({ total: 0, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 0 });
const formatter = new Intl.NumberFormat();
const number = (value: number) => formatter.format(value);
function resultSummary(result: RemoteEnrichmentResult<LocalGraph>): AffectedResult | undefined {
  if (result.outcome === 'read') return undefined;
  let reason: string;
  if (result.outcome === 'partial') reason = 'Some bindings could not be read';
  else if (result.outcome === 'cutoff') reason = 'Inspection stopped at the discovery limit';
  else if (result.outcome === 'unsuccessful') switch (result.reason) {
    case 'timeout': case 'transport': reason = 'Unreachable during this scan'; break;
    case 'no-route': reason = 'No advertised route'; break;
    case 'policy-blocked': reason = 'Remote route blocked by safety policy'; break;
    case 'invalid-data': case 'prepare-failed': case 'lookup-invalid-data': case 'lookup-limited': reason = 'Remote data was invalid'; break;
    case 'lookup-timeout': case 'lookup-transport': case 'lookup-interrupted': reason = 'Discovery lookup failed'; break;
    default: reason = 'Remote inspection was unsuccessful';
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

  let counts = emptyCounts();
  let batchCounts: RemoteEnrichmentBatch<LocalGraph>['counts'] = { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 };
  let latestInventory: RemoteInventoryProgress | undefined;
  let graph: LocalGraph | undefined;
  let open = false;
  let settled = false;
  let page = 0;
  let disposed = false;
  const results = new Map<string, AffectedResult>();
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
  header.append(title, closeButton);

  const totals = doc.createElement('p');
  totals.className = 'discovery-total';
  totals.setAttribute('data-discovery-total', '');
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
  panel.setAttribute('aria-labelledby', titleId);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.classList.add('discovery-panel');
  panel.replaceChildren(header, totals, strip, legend, caveats, listTitle, list, empty, pagination, feedback);
  panel.hidden = true;

  const buildCounts = (current: LocalGraph): Counts => {
    const nextCounts = emptyCounts();
    let referenced = 0;
    let scheduledLocal = 0;
    for (const node of current.nodes.values()) {
      if (node.origin === 'local') nextCounts.local += 1;
      else if (node.origin === 'referenced') referenced += 1;
      if (node.origin === 'local' && (node.bindingsRead === 'unread' || localResultKeys.has(node.key))) scheduledLocal += 1;
    }
    nextCounts.total = current.nodes.size;
    nextCounts.read = batchCounts.read;
    nextCounts.partial = batchCounts.partial;
    nextCounts.unreachable = batchCounts.unreachable;
    nextCounts.noRoute = batchCounts.noRoute;
    nextCounts.invalid = batchCounts.invalid;
    nextCounts.unresolved = batchCounts.unresolved;
    nextCounts.lookupFailed = batchCounts.lookupFailed;
    const expectedOwners = referenced + scheduledLocal;
    nextCounts.pending = batchCounts.pending + Math.max(0, expectedOwners - batchCounts.total);
    return nextCounts;
  };

  const issueCount = () => batchCounts.partial + batchCounts.unsuccessful;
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
    } else if (restoreFocus) toggle.focus({ preventScroll: true });
  };

  function render() {
    const current = graph;
    counts = current ? buildCounts(current) : emptyCounts();
    const issueTotal = issueCount();
    const limited = historyWarnings.size > 0 || (latestInventory && (latestInventory.state === 'failed' || latestInventory.state === 'limited' || latestInventory.local === 'limited' || (settled && latestInventory.local === 'unknown')));
    indicator.textContent = issueTotal ? `${number(issueTotal)} ${issueTotal === 1 ? 'issue' : 'issues'}` : limited ? 'Limited scan' : !settled ? 'Checking…' : '';
    indicator.classList.toggle('has-issues', issueTotal > 0 || !!limited);
    const categories = [
      ['Inspected', counts.read, 'read'], ['Partial', counts.partial, 'partial'],
      ['Unreachable', counts.unreachable, 'unreachable'], ['No advertised route', counts.noRoute, 'no-route'],
      ['Invalid data', counts.invalid, 'invalid'], ['Unresolved', counts.unresolved, 'unresolved'],
      ['Lookup failed', counts.lookupFailed, 'lookup-failed'], ['Pending', counts.pending, 'pending']
    ] as const;
    const present = categories.filter(([, count]) => count > 0);
    const description = present.map(([label, count]) => `${label.toLowerCase()} ${number(count)}`).join(' · ');
    const unavailable = !counts.total && latestInventory?.state === 'failed' && latestInventory.local === 'unknown';
    const totalLabel = unavailable ? 'Inventory unavailable' : `${number(counts.total)} ${counts.total === 1 ? 'node' : 'nodes'}`;
    const limitation = historyWarnings.size ? 'Saved history incomplete' : unavailable ? totalLabel : 'Inventory incomplete';
    const hint = [description, limited && limitation].filter(Boolean).join(' · ') || 'Discovery details';
    toggle.dataset.hint = hint;
    toggle.setAttribute('aria-label', `Discovery details: ${totalLabel}${hint === totalLabel ? '' : `. ${hint}`}`);
    if (!open) return;
    totals.textContent = unavailable ? totalLabel : `${totalLabel} · ${number(counts.local)} local`;
    empty.textContent = unavailable ? 'The scan could not confirm which nodes are present.'
      : !counts.total ? 'No remote nodes to inspect.' : settled ? 'No individual inspection issues.' : 'No issues reported so far.';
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
      li.querySelector<HTMLElement>('[data-node-reason]')!.textContent = owner.reason;
      const locateButton = li.querySelector<HTMLButtonElement>('[data-locate-owner]')!;
      locateButton.dataset.locateOwner = owner.key;
      locateButton.setAttribute('aria-label', `Locate ${owner.name}`);
      locateButton.dataset.hint = `Locate ${owner.name}`;
      return li;
    });
    const focusedOwner = doc.activeElement instanceof doc.defaultView!.HTMLElement
      ? doc.activeElement.closest<HTMLElement>('[data-owner-key]')?.dataset.ownerKey : undefined;
    list.replaceChildren(...rows);
    if (focusedOwner) rows.find((row) => row.dataset.ownerKey === focusedOwner)?.querySelector<HTMLButtonElement>('[data-locate-owner]')?.focus({ preventScroll: true });
    list.hidden = rows.length === 0;
    empty.hidden = rows.length > 0;
    listTitle.hidden = rows.length === 0;
    pagination.hidden = affected.length <= pageSize;
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
    pageLabel.textContent = `Page ${page + 1} of ${pages}`;
    toggle.setAttribute('aria-controls', panelId);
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
    if (open && event.target instanceof Node && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false, false);
  };
  const onClick = (event: Event) => {
    const target = event.target;
    if (!(target instanceof doc.defaultView!.Element)) return;
    const button = target.closest<HTMLButtonElement>('[data-locate-owner]');
    if (!button) return;
    const key = button.dataset.locateOwner;
    if (!key) return;
    feedback.textContent = locate(key) ? '' : 'Not on map yet';
    if (!feedback.textContent) setOpen(false, false);
  };
  toggle.addEventListener('click', onToggle);
  closeButton.addEventListener('click', onClose);
  previous.addEventListener('click', () => { page = Math.max(0, page - 1); render(); });
  next.addEventListener('click', () => { page += 1; render(); });
  panel.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerdown', onOutside, true);
  toggle.setAttribute('aria-expanded', 'false');
  render();

  return {
    update(nextGraph: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>) {
      if (disposed) return;
      graph = nextGraph;
      latestInventory = batch.inventory;
      batchCounts = batch.counts;
      for (const result of batch.results) {
        if (result.outcome !== 'cutoff' && result.source === 'local') localResultKeys.add(result.owner.key);
        const summary = resultSummary(result);
        if (summary) results.set(result.owner.key, summary);
      }
      if (batch.finish === 'complete') settled = true;
      render();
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

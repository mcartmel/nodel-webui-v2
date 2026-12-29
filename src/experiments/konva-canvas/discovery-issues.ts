import { glyph, iconButton } from './canvas-controls';
import { diagnosticDiscoveryIssue, type DiscoverySummary, type IssueOwner, type ScanIssue, type ScanOutcome } from './discovery-summary';
import { assignmentDiagnosticKey, presenceLabels, type OwnerDiagnostics, type WiringSample } from './topology-diagnostics';
import { addressReasonLabel, addressStateLabel, bindingRuntimeFault } from './topology-presentation';

export type DiscoveryIssueFilter = 'all' | 'discovery' | 'bindings' | 'partial' | 'failed';
export type DiscoveryFailureFilter = Exclude<ScanOutcome, 'pending' | 'read' | 'partial'>;
export interface DiscoveryFilterState {
  readonly filter: DiscoveryIssueFilter;
  readonly failureReason?: DiscoveryFailureFilter;
}

const pageSize = 12;
const faultStep = 6;
const format = new Intl.NumberFormat();
const text = (element: HTMLElement, value: string) => {
  if (element.textContent !== value) element.textContent = value;
};
const attribute = (element: HTMLElement, name: string, value: string) => {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
};

function compareIssueOwners(a: IssueOwner, b: IssueOwner) {
  // Collation can equate distinct strings (e.g. with a zero-width space).
  return a.name.localeCompare(b.name) || a.key.localeCompare(b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

function matches(row: IssueOwner, state: DiscoveryFilterState, outcome: ScanOutcome | undefined) {
  switch (state.filter) {
    case 'all': return true;
    case 'discovery': return row.discovery;
    case 'bindings': return row.faults > 0;
    case 'partial': return row.discovery && outcome === 'partial';
    case 'failed': return row.discovery && !!outcome && outcome !== 'pending' && outcome !== 'read' && outcome !== 'partial' &&
      (!state.failureReason || outcome === state.failureReason);
  }
}

function reasonFor(row: IssueOwner, owner: OwnerDiagnostics | undefined, result: ScanIssue | undefined, outcome: ScanOutcome | undefined, bindingsOnly: boolean) {
  if (row.discovery && !bindingsOnly) {
    if (owner?.presence) return presenceLabels[owner.presence];
    if (owner?.address && diagnosticDiscoveryIssue(owner, outcome === 'pending')) {
      return `${addressStateLabel(owner.address.state)} · ${addressReasonLabel(owner.address.reason)}`;
    }
    if (result) return result.reason;
    if (owner?.unavailable) return 'Inspection unavailable';
  }
  return row.faults ? 'Binding fault' : 'Inspection issue';
}

interface IssueRow {
  readonly li: HTMLLIElement;
  readonly icon: HTMLElement;
  readonly name: HTMLButtonElement;
  readonly reason: HTMLElement;
  readonly locate: HTMLButtonElement;
  readonly collapse: HTMLElement;
  readonly faults: HTMLElement;
  readonly more: HTMLButtonElement;
  readonly faultButtons: Map<string, HTMLButtonElement>;
}

/** Only the visible page is mounted. Fault controls are keyed by assignment, never recycled for another one. */
export function createDiscoveryIssues(panel: HTMLElement, id: string, options: {
  hideHints: (within: Element) => void;
  fallbackFocus: () => HTMLElement;
  owner: (key: string) => OwnerDiagnostics | undefined;
  outcome: (key: string) => ScanOutcome | undefined;
  result: (key: string) => ScanIssue | undefined;
  locate: (key: string, name: HTMLButtonElement) => void;
  inspect: (key: string, identity: string) => void;
}) {
  const doc = panel.ownerDocument;
  const section = doc.createElement('section');
  section.setAttribute('aria-labelledby', id);
  const title = doc.createElement('h3'); title.id = id; title.className = 'discovery-issues-title'; title.textContent = 'Issues';
  const count = doc.createElement('span'); count.dataset.issueCount = ''; count.setAttribute('role', 'status');
  title.append(' · ', count);
  const list = doc.createElement('ul'); list.className = 'discovery-issues'; list.dataset.issueList = ''; list.setAttribute('role', 'list');
  const empty = doc.createElement('p'); empty.className = 'discovery-empty'; empty.dataset.issueEmpty = ''; empty.setAttribute('role', 'status');
  const pager = doc.createElement('nav'); pager.className = 'discovery-pagination'; pager.dataset.issuePagination = '';
  pager.setAttribute('aria-label', 'Topology issue pages');
  const prev = doc.createElement('button'); prev.className = 'nodel-button nodel-button-ghost'; prev.dataset.issuePrevious = '';
  iconButton(prev, 'previous', 'Previous issue page', 'Previous page');
  const next = doc.createElement('button'); next.className = prev.className; next.dataset.issueNext = '';
  iconButton(next, 'next', 'Next issue page', 'Next page');
  const pageLabel = doc.createElement('span'); pageLabel.dataset.issuePage = ''; pageLabel.setAttribute('role', 'status');
  pager.append(prev, pageLabel, next);
  section.append(title, list, empty);

  const rows = new Map<string, IssueRow>();
  const inspectIdentities = new WeakMap<HTMLButtonElement, string>();
  let issueSource: readonly IssueOwner[] | undefined;
  let orderedIssues: readonly IssueOwner[] = [];
  let page = 0;
  let pages = 1;
  let expanded: string | undefined;
  let limit = faultStep;

  function createRow(key: string): IssueRow {
    const li = doc.createElement('li'); li.dataset.ownerKey = key;
    const heading = doc.createElement('div'); heading.className = 'discovery-issue-heading';
    const icon = doc.createElement('span'); icon.className = 'discovery-issue-icon'; icon.setAttribute('aria-hidden', 'true');
    const copy = doc.createElement('div'); copy.className = 'discovery-node-text';
    const name = doc.createElement('button'); name.type = 'button'; name.className = 'discovery-issue-name'; name.dataset.issueName = '';
    const reason = doc.createElement('span'); reason.dataset.issueReason = '';
    const locate = doc.createElement('button'); locate.className = 'nodel-button nodel-button-ghost'; locate.dataset.locateOwner = key;
    iconButton(locate, 'locate', 'Locate node', 'Locate');
    copy.append(name, reason);
    heading.append(icon, copy, locate);
    const collapse = doc.createElement('nodel-collapse'); collapse.dataset.issueFaults = ''; collapse.hidden = true;
    const faults = doc.createElement('div'); faults.className = 'discovery-faults';
    const more = doc.createElement('button'); more.type = 'button'; more.className = 'nodel-button nodel-button-ghost'; more.dataset.issueShowMore = '';
    collapse.append(faults, more);
    li.append(heading, collapse);
    return { li, icon, name, reason, locate, collapse, faults, more, faultButtons: new Map() };
  }

  function reconcileFaults(row: IssueRow, issue: IssueOwner, owner: OwnerDiagnostics | undefined, active: Element | null) {
    const isOpen = expanded === issue.key && issue.faults > 0;
    if (row.collapse.hasAttribute('open') !== isOpen) row.collapse.toggleAttribute('open', isOpen);
    if (row.collapse.hidden !== !issue.faults) row.collapse.hidden = !issue.faults;
    if (issue.faults) attribute(row.collapse, 'label', `${format.format(issue.faults)} binding ${issue.faults === 1 ? 'fault' : 'faults'}`);
    const samples = new Map<string, WiringSample>();
    if (isOpen) for (const sample of owner?.samples ?? []) {
      if (bindingRuntimeFault(sample)) samples.set(assignmentDiagnosticKey(sample), sample);
    }
    const wanted = [...samples.keys()].slice(0, limit);
    const focused = active && row.faults.contains(active) ? inspectIdentities.get(active as HTMLButtonElement) : undefined;
    // Keep an exact focused assignment in view if new faults appeared before it.
    if (focused && samples.has(focused) && !wanted.includes(focused)) wanted.push(focused);
    const wantedKeys = new Set(wanted);
    for (const [identity, button] of row.faultButtons) if (!wantedKeys.has(identity)) {
      options.hideHints(button);
      button.remove();
      row.faultButtons.delete(identity);
    }
    let nextFocus: HTMLElement | undefined;
    wanted.forEach((identity, index) => {
      const sample = samples.get(identity)!;
      let button = row.faultButtons.get(identity);
      if (!button) {
        button = doc.createElement('button'); button.type = 'button'; button.className = 'nodel-button nodel-button-ghost';
        button.dataset.inspectOwner = issue.key;
        inspectIdentities.set(button, identity);
        row.faultButtons.set(identity, button);
        nextFocus ??= button;
      }
      if (button.dataset.inspectAlias !== sample.alias) button.dataset.inspectAlias = sample.alias;
      if (button.dataset.inspectKind !== sample.kind) button.dataset.inspectKind = sample.kind;
      text(button, `${sample.kind} · ${sample.alias} — ${sample.reason || sample.state}`);
      attribute(button, 'aria-label', `Inspect ${sample.kind} binding ${sample.alias} on ${issue.name}: ${sample.reason || sample.state}`);
      const atIndex = row.faults.children[index];
      if (atIndex !== button) row.faults.insertBefore(button, atIndex ?? null);
    });
    const remaining = samples.size - wanted.length;
    if (row.more.hidden !== (remaining === 0)) row.more.hidden = remaining === 0;
    if (remaining) text(row.more, `Show more (${format.format(remaining)} remaining)`);
    return active === row.more && row.more.hidden ? nextFocus ?? row.faultButtons.get(wanted.at(-1) ?? '') : undefined;
  }

  function render(summary: DiscoverySummary | undefined, filter: DiscoveryFilterState, emptyMessage: string, preserveFocus = true, changedKeys?: ReadonlySet<string>) {
    // This path is only reached while open. Sort once for each new snapshot,
    // not for toolbar counts, age ticks, page changes or filter changes.
    const source = summary?.issues;
    if (issueSource !== source) {
      issueSource = source;
      orderedIssues = source ? [...source].sort(compareIssueOwners) : [];
    }
    const active = doc.activeElement;
    const focusedRow = active?.closest<HTMLElement>('[data-owner-key]');
    const focusedKey = focusedRow?.parentElement === list ? focusedRow.dataset.ownerKey : undefined;
    const focusedIndex = focusedKey ? [...list.children].indexOf(focusedRow!) : 0;
    const scroll = panel.scrollTop;
    const filtered = orderedIssues.filter(row => matches(row, filter, options.outcome(row.key)));
    if (expanded && !orderedIssues.some(row => row.key === expanded && row.faults)) { expanded = undefined; limit = faultStep; }
    pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (preserveFocus && focusedKey) {
      const index = filtered.findIndex(row => row.key === focusedKey);
      // If preceding changes crossed a page boundary, follow the focused owner.
      if (index >= 0) page = Math.floor(index / pageSize);
    }
    page = Math.min(page, pages - 1);
    const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
    const keys = new Set(visible.map(issue => issue.key));
    for (const [key, row] of rows) if (!keys.has(key)) {
      options.hideHints(row.li);
      row.li.remove();
      rows.delete(key);
    }
    let preferred: HTMLElement | undefined;
    visible.forEach((issue, index) => {
      let row = rows.get(issue.key);
      const update = !row || !changedKeys || changedKeys.has(issue.key);
      if (!row) { row = createRow(issue.key); rows.set(issue.key, row); }
      if (update) {
        const icon = issue.discovery && filter.filter !== 'bindings' ? 'warning' : 'binding-fault';
        if (row.icon.dataset.icon !== icon) { row.icon.dataset.icon = icon; row.icon.replaceChildren(glyph(icon)); }
        text(row.name, issue.name);
        const revealed = row.li.querySelector<HTMLElement>('[data-issue-full-name]');
        if (revealed) text(revealed, issue.name);
        attribute(row.locate, 'aria-label', `Locate ${issue.name}`);
        const owner = options.owner(issue.key);
        text(row.reason, reasonFor(issue, owner, options.result(issue.key), options.outcome(issue.key), filter.filter === 'bindings'));
        preferred = reconcileFaults(row, issue, owner, active) ?? preferred;
      }
      const atIndex = list.children[index];
      if (atIndex !== row.li) {
        if (row.li.isConnected) options.hideHints(row.li);
        list.insertBefore(row.li, atIndex ?? null);
      }
    });
    text(count, `${format.format(filtered.length)} affected ${filtered.length === 1 ? 'node' : 'nodes'}`);
    if (list.hidden !== !visible.length) list.hidden = !visible.length;
    text(empty, visible.length ? '' : emptyMessage);
    if ((pages === 1 && !pager.hidden) || (page === 0 && !prev.disabled) || (page === pages - 1 && !next.disabled)) {
      if (pages === 1) options.hideHints(pager);
      else if (page === 0) options.hideHints(prev);
      else if (page === pages - 1) options.hideHints(next);
    }
    if (pager.hidden !== (pages === 1)) pager.hidden = pages === 1;
    if (prev.disabled !== (page === 0)) prev.disabled = page === 0;
    if (next.disabled !== (page === pages - 1)) next.disabled = page === pages - 1;
    text(pageLabel, `Page ${page + 1} of ${pages}`);
    if (panel.scrollTop !== scroll) panel.scrollTop = scroll;

    if (preferred) preferred.focus({ preventScroll: true });
    else if (focusedKey) {
      const owner = rows.get(focusedKey);
      if (active?.isConnected && !active.closest('[hidden]') && (!owner?.faults.contains(active) || owner.collapse.hasAttribute('open'))) {
        if (doc.activeElement !== active) (active as HTMLElement).focus({ preventScroll: true });
      } else if (owner) {
        (owner.collapse.hidden ? owner.name : owner.collapse.querySelector('summary') ?? owner.name).focus({ preventScroll: true });
      } else {
        (rows.get(visible[Math.min(focusedIndex, visible.length - 1)]?.key ?? '')?.name ?? options.fallbackFocus()).focus({ preventScroll: true });
      }
    } else if ((active === prev && prev.disabled) || (active === next && next.disabled)) {
      (pager.hidden ? rows.get(visible[0]?.key ?? '')?.name ?? options.fallbackFocus() : active === prev ? next : prev).focus({ preventScroll: true });
    }
  }

  return {
    section, pager,
    resetPage() { page = 0; },
    updateEmptyMessage(message: string) { if (list.hidden) text(empty, message); },
    render,
    click(event: Event, target: Element, rerender: () => void) {
      const control = target.closest('button, summary');
      if (control === prev || control === next) {
        if ((control === prev ? prev.disabled : next.disabled) || pager.hidden) return true;
        page += control === prev ? -1 : 1;
        rerender();
        // A taller page can move an in-flow pager below the visible sheet.
        if (pager.contains(doc.activeElement)) doc.activeElement?.scrollIntoView?.({ block: 'nearest' });
        return true;
      }
      const li = target.closest<HTMLElement>('[data-owner-key]');
      const key = li?.dataset.ownerKey;
      const row = key === undefined ? undefined : rows.get(key);
      if (key === undefined || !row || row.li !== li) return false;
      if (control === row.name || control === row.locate) options.locate(key, row.name);
      else if (control === row.more && expanded === key && !row.more.hidden) { limit += faultStep; rerender(); }
      else if (control?.matches('summary') && row.collapse.contains(control) && !row.collapse.hidden) {
        // Use the native summary button for pointer, touch and keyboard. Set the
        // host's open state synchronously so two disclosures cannot race toggles.
        event.preventDefault();
        expanded = expanded === key ? undefined : key;
        limit = faultStep;
        rerender();
      } else if (control instanceof doc.defaultView!.HTMLButtonElement && expanded === key && row.faults.contains(control)) {
        const identity = inspectIdentities.get(control);
        if (identity !== undefined) options.inspect(key, identity);
      }
      return true;
    }
  };
}

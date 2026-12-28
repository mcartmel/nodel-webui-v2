import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyRemoteDiscovery, buildLocalGraph, localGraphNodeId, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { createDiscoveryPanel } from '../src/experiments/konva-canvas/discovery-panel';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';
import { ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import { incompleteHistory } from '../src/experiments/konva-canvas/remembered-map-model';
import { bindCanvasHints } from '../src/experiments/konva-canvas/canvas-controls';
import type { AddressDiagnostics, OwnerDiagnostics, TopologyDiagnostics, WiringSample } from '../src/experiments/konva-canvas/topology-diagnostics';
import { addressReasonLabel, addressStateLabel } from '../src/experiments/konva-canvas/topology-presentation';
import { splitSceneCount, type SceneCounts } from '../src/experiments/konva-canvas/scene-counts';

const inventory = { state: 'complete', coverage: 'HTTP advertisements only', local: 'known', rows: 3, discardedRows: 0, advertised: 3, omittedAdmissions: 0 } as const;
const emptyBatch = (): RemoteEnrichmentBatch<LocalGraph> => ({ discoveries: [], results: [], inventory, counts: {
  total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0
}, paused: false });
const scene = (nodes: number, history = 0): SceneCounts => ({ nodes: splitSceneCount(nodes, history), connections: splitSceneCount(0, 0) });
const unsuccessful = (owner: ReturnType<typeof ownerFromName>, reason: 'no-route' | 'transport' = 'no-route') => ({
  owner, lookupState: reason === 'no-route' ? 'no-route' as const : 'found' as const, issues: [], attempts: [], source: 'remote' as const,
  outcome: 'unsuccessful' as const, reason
});
const batchWith = (results: RemoteEnrichmentBatch<LocalGraph>['results'], counts: Partial<RemoteEnrichmentBatch<LocalGraph>['counts']> = {}): RemoteEnrichmentBatch<LocalGraph> => ({
  ...emptyBatch(), results, counts: { ...emptyBatch().counts, total: results.length, unsuccessful: results.filter((result) => result.outcome === 'unsuccessful').length,
    noRoute: results.filter((result) => result.outcome === 'unsuccessful' && result.reason === 'no-route').length, ...counts }
});

function setup() {
  document.body.replaceChildren();
  const root = document.createElement('main');
  root.className = 'experiment-shell';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.dataset.discoveryToggle = '';
  const summary = document.createElement('span');
  summary.dataset.topologyShortSummary = '';
  summary.textContent = '4 discovered';
  toggle.append(summary);
  const panel = document.createElement('section');
  panel.dataset.discoveryPanel = '';
  const scope = document.createElement('p'); scope.dataset.inventoryScope = ''; scope.textContent = 'HTTP advertisements only';
  panel.append(scope);
  root.append(toggle, panel);
  document.body.append(root);
  const graph = buildLocalGraph({ locals: [{ name: 'Local', readState: 'read', actions: [{ alias: 'remote', node: 'Unreachable', endpoint: 'action' }], events: [] }] });
  const failed = ownerFromName('Unreachable');
  return { root, toggle, panel, scope, graph, failed };
}

afterEach(() => { document.body.replaceChildren(); });

describe('Konva discovery panel', () => {
  it('renders published scene snapshots as an accessible compact table and retains the scope element', () => {
    const { root, toggle, panel, scope } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    expect(panel.querySelector('[data-inventory-scope]')).toBe(scope);
    expect(panel.querySelector('[data-map-stats] caption')?.textContent).toBe('On this map');
    expect(panel.querySelector('[data-map-stats]')?.textContent).toContain('Unavailable');
    controller.updateScene({ nodes: splitSceneCount(6, 2), connections: splitSceneCount(4, 1) });
    toggle.click();
    const table = panel.querySelector<HTMLTableElement>('[data-map-stats]')!;
    expect([...table.querySelectorAll<HTMLTableRowElement>('tbody tr')].map((row) => [...row.cells].map((cell) => cell.textContent))).toEqual([
      ['Nodes', '4', '2', '6'], ['Connections', '3', '1', '4']
    ]);
    expect(table.querySelectorAll('tbody th[scope="row"]')).toHaveLength(2);
    controller.updateScene(undefined);
    expect(table.textContent).toContain('Unavailable');
    controller.dispose();
    expect(panel.querySelector('[data-inventory-scope]')).toBe(scope);
  });

  it('keeps accepted scan admission and local counts stable through scene-only updates and reopens', () => {
    const { root, toggle, panel } = setup();
    const graph = buildLocalGraph({ locals: ['One', 'Two', 'Retired'].map(name => ({ name, readState: 'read' as const })) });
    const controller = createDiscoveryPanel(root, () => false);
    const members = new Set([ownerFromName('One').key, ownerFromName('Two').key]);
    controller.update(graph, { ...emptyBatch(), refresh: true }, members);
    controller.updateScene(scene(1));
    toggle.click();
    const total = panel.querySelector('[data-discovery-total]')!;
    expect(total.textContent).toBe('1 on map · 2 admitted · 2 local');
    const values = vi.spyOn(graph.nodes, 'values');
    controller.updateScene(scene(2));
    expect(total.textContent).toBe('2 on map · 2 admitted · 2 local');
    controller.updateScene(scene(3, 1));
    expect(total.textContent).toBe('3 on map · 2 admitted · 2 local');
    toggle.click();
    toggle.click();
    expect(total.textContent).toBe('3 on map · 2 admitted · 2 local');
    expect(values).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('labels full admitted inventory separately from unpublished deferred nodes', () => {
    const { root, toggle, panel } = setup();
    const graph = buildLocalGraph({ locals: Array.from({ length: 46 }, (_, index) => ({ name: `Node${index}`, readState: 'read' as const })) });
    const controller = createDiscoveryPanel(root, () => false);
    controller.updateScene(scene(2));
    controller.update(graph, emptyBatch());
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toContain('2 on map · 46 admitted');
    expect(panel.querySelector('[data-discovery-total]')?.textContent).not.toContain('46 nodes');
    controller.dispose();
  });

  it('reports address comparison state alongside discovery status without linking advertised addresses', () => {
    const { root, toggle, panel, failed } = setup();
    const address: AddressDiagnostics = { state: 'conflict', reason: 'configuration-disagreement', checkedAt: 100,
      alternatives: [{ address: 'https://private.example:7443/nodes/Unreachable', host: 'reachable', source: 'get', configuration: 'complete' }] };
    const owner: OwnerDiagnostics = { name: failed.name, address, eligible: 0, samples: [] };
    const model: TopologyDiagnostics = { owners: new Map([[failed.key, owner]]), background: true, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const controller = createDiscoveryPanel(root, () => false);
    controller.bindDiagnostics(model, () => false);
    toggle.click();
    const row = panel.querySelector('[data-diagnostics-list]')!;
    expect(row.textContent).toContain(addressStateLabel(address.state));
    expect(row.textContent).toContain(addressReasonLabel(address.reason));
    expect(row.textContent).toContain('checked');
    expect(row.querySelector('a')).toBeNull();
    controller.dispose();
  });

  it('prefers explicit address comparison status on affected rows while preserving unrelated scan outcomes', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const other = ownerFromName('Other unavailable');
    const address: AddressDiagnostics = { state: 'conflict', reason: 'configuration-disagreement', checkedAt: 100, alternatives: [] };
    const diagnostics: TopologyDiagnostics = { owners: new Map([[failed.key, { name: failed.name, address, eligible: 0, samples: [] }]]),
      background: false, scanning: false, lastInventory: 90, lastPass: 100, complete: false, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const blocked = { ...unsuccessful(failed, 'transport'), reason: 'policy-blocked' as const };
    const stillBlocked = { ...unsuccessful(other, 'transport'), reason: 'policy-blocked' as const };
    const controller = createDiscoveryPanel(root, () => false);
    controller.bindDiagnostics(diagnostics, () => false);
    controller.update(graph, batchWith([blocked, stillBlocked]));
    toggle.click();
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-discovery-nodes] li')];
    const conflictingRow = rows.find((row) => row.textContent?.includes(failed.name));
    const unrelatedRow = rows.find((row) => row.textContent?.includes(other.name));
    expect(conflictingRow?.textContent).toContain('Conflicting configurations');
    expect(conflictingRow?.textContent).toContain('binding configurations disagree');
    expect(conflictingRow?.textContent).not.toContain('Remote route blocked by safety policy');
    expect(unrelatedRow?.textContent).toContain('Remote route blocked by safety policy');
    controller.dispose();
  });

  it('binds topology refresh, background preference and exact runtime fault navigation', () => {
    const { root, toggle, panel, failed } = setup();
    const sample: WiringSample = { kind: 'action', alias: 'power', targetKey: failed.key, endpoint: 'switch', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const owner = { name: failed.name, presence: 'lost' as const, lastConfirmedAt: 20, lastAttempt: 80, lastRead: 100, eligible: 1, samples: [sample] };
    const refresh = vi.fn(); const setBackground = vi.fn(); const subscribe = vi.fn(() => () => undefined);
    const model: TopologyDiagnostics = { owners: new Map([[failed.key, owner]]), background: true, scanning: false, lastInventory: Date.now() - 120_000, lastPass: Date.now() - 180_000, complete: true,
      refresh, inspect: vi.fn(), setBackground, subscribe };
    const inspectFault = vi.fn(() => true);
    const controller = createDiscoveryPanel(root, () => true);
    controller.bindDiagnostics(model, inspectFault);
    toggle.click();
    expect(panel.querySelector('[data-diagnostics-summary]')?.textContent).toContain('Pass complete');
    expect(panel.querySelector('[data-diagnostics-summary]')?.textContent).toContain('Inventory 2m ago');
    expect(panel.querySelector('[data-diagnostics-summary]')?.textContent).toContain('Lost nodes 1');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('No longer discovered');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Missing action point');
    const refreshButton = panel.querySelector<HTMLButtonElement>('[data-refresh-topology]')!;
    expect(refreshButton.getAttribute('aria-label')).toBe('Refresh topology');
    expect(refreshButton.querySelector('svg')).not.toBeNull();
    refreshButton.click();
    expect(refresh).toHaveBeenCalledTimes(1);
    const background = panel.querySelector<HTMLInputElement>('[data-background-checks]')!;
    background.checked = false;
    background.dispatchEvent(new Event('change', { bubbles: true }));
    expect(setBackground).toHaveBeenCalledWith(false);
    const inspect = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    inspect.click();
    expect(inspectFault).toHaveBeenCalledWith(failed.key, sample);
    expect(panel.hidden).toBe(true);
    controller.dispose();
  });

  it('clears recovered current-scan results and filters refresh issues to latest graph membership', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    expect(toggle.querySelector('.discovery-toggle-indicator')?.textContent).toContain('1');
    const returning = { ...graph, nodes: new Map([...graph.nodes].filter(([, node]) => node.key !== failed.key)) };
    controller.update(returning, { ...batchWith([unsuccessful(failed)]), refresh: true });
    toggle.click();
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).not.toContain(failed.name);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    controller.update(graph, batchWith([{ ...unsuccessful(failed), outcome: 'read' as const, prepared: graph }]));
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).not.toContain(failed.name);
    controller.dispose();
  });

  it('groups discovery and inspection status under one owner row and keeps exact fault inspection', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const saved: WiringSample = { ...fault, alias: 'healthy', state: 'Wired', status: 'wired', reason: '', fault: false };
    const owners = new Map([
      [failed.key, { name: failed.name, presence: 'lost' as const, lastConfirmedAt: 10, lastAttempt: 90, lastRead: 100, eligible: 2, samples: [fault, saved] }],
      ['saved-only', { name: 'Saved only', lastConfirmedAt: 5, lastAttempt: 90, eligible: 1, samples: [saved] }],
      ['unavailable', { name: 'Unknown owner', unavailable: true, lastAttempt: 90, eligible: 1, samples: [] }],
      ['first-miss', { name: 'First miss', presence: 'missing' as const, lastConfirmedAt: 10, lastAttempt: 90, eligible: 1, samples: [] }],
      ['never-seen', { name: 'Never seen', presence: 'unresolved' as const, lastAttempt: 90, eligible: 1, samples: [] }],
      ['healthy-current', { name: 'Healthy current', lastConfirmedAt: 90, lastAttempt: 90, eligible: 1, samples: [saved] }]
    ]);
    const model: TopologyDiagnostics = { owners, background: true, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const inspectFault = vi.fn(() => true);
    const controller = createDiscoveryPanel(root, () => true);
    controller.bindDiagnostics(model, inspectFault);
    controller.update(graph, batchWith([unsuccessful(failed)]), new Map([['healthy-current', true]]));
    toggle.click();
    expect(panel.querySelectorAll(`[data-locate-owner="${failed.key}"]`)).toHaveLength(1);
    expect(panel.querySelectorAll('[data-discovery-nodes] li')).toHaveLength(1);
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).toContain('No longer discovered');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Missing action point');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Last confirmed discovery');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).not.toContain('Healthy current');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Inspection unavailable');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Not seen on last check');
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).toContain('Not discovered');
    expect(panel.querySelector('[data-diagnostics-summary]')?.textContent).toContain('Binding checks 4/7');
    panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!.click();
    expect(inspectFault).toHaveBeenCalledWith(failed.key, fault);
    controller.dispose();
  });

  it('paginates every runtime fault beyond the first three controls', () => {
    const { root, toggle, panel, failed } = setup();
    const samples: WiringSample[] = Array.from({ length: 25 }, (_, index) => ({ kind: 'action', alias: `action-${index}`, targetKey: failed.key,
      endpoint: `Endpoint${index}`, state: 'MissingActionPoint', status: 'fault', reason: `Missing ${index}`, fault: true, checkedAt: 100 }));
    const owner = { name: failed.name, eligible: samples.length, samples };
    const model: TopologyDiagnostics = { owners: new Map([[failed.key, owner]]), background: true, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const controller = createDiscoveryPanel(root, () => true);
    controller.bindDiagnostics(model, () => true);
    toggle.click();
    const inspectButtons = () => [...panel.querySelectorAll<HTMLButtonElement>('[data-inspect-owner]')];
    expect(inspectButtons()).toHaveLength(12);
    expect(panel.querySelector('[data-diagnostics-page]')?.textContent).toBe('Page 1 of 3');
    const found = new Set(inspectButtons().map((button) => button.dataset.inspectAlias));
    panel.querySelector<HTMLButtonElement>('[data-diagnostics-next]')!.click();
    expect(inspectButtons()).toHaveLength(12);
    expect(panel.querySelector('[data-diagnostics-page]')?.textContent).toBe('Page 2 of 3');
    for (const button of inspectButtons()) found.add(button.dataset.inspectAlias);
    panel.querySelector<HTMLButtonElement>('[data-diagnostics-next]')!.click();
    expect(inspectButtons()).toHaveLength(1);
    expect(panel.querySelector('[data-diagnostics-page]')?.textContent).toBe('Page 3 of 3');
    for (const button of inspectButtons()) found.add(button.dataset.inspectAlias);
    expect(found.size).toBe(samples.length);
    expect(panel.querySelector('[data-diagnostics-page]')?.textContent).toBe('Page 3 of 3');
    controller.dispose();
  });

  it('uses actual live graph ids and preserves focused fault identity without stale navigation', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const current = ownerFromName('Current live node');
    applyRemoteDiscovery(graph, { owner: current, lookupState: 'found' });
    const liveOwner = { name: current.name, lastConfirmedAt: Date.now(), eligible: 0, samples: [] };
    const fault: WiringSample = { kind: 'event', alias: 'changed', targetKey: failed.key, endpoint: 'Changed', state: 'MissingEventPoint', status: 'fault', reason: 'Missing event point', fault: true, checkedAt: Date.now() };
    let owners = new Map<string, OwnerDiagnostics>([[current.key, liveOwner], [failed.key, { name: failed.name, eligible: 1, samples: [fault] }]]);
    const listeners: ((changed: ReadonlySet<string>) => void)[] = [];
    const model: TopologyDiagnostics = { get owners() { return owners; }, background: true, scanning: false, lastInventory: Date.now(), lastPass: Date.now(), complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { listeners.push(listener); return () => undefined; } };
    const inspectFault = vi.fn(() => true);
    const controller = createDiscoveryPanel(root, () => true);
    controller.bindDiagnostics(model, inspectFault);
    controller.update(graph, emptyBatch());
    expect(graph.nodes.has(localGraphNodeId(current.key))).toBe(true);
    toggle.click();
    expect(panel.querySelector('[data-diagnostics-list]')?.textContent).not.toContain('Current live node');
    const first = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    first.focus();
    listeners[0]!(new Set([failed.key]));
    expect(panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')).toBe(first);
    expect(document.activeElement).toBe(first);
    const oldIdentity = first.dataset.inspectIdentity;
    const replacement: WiringSample = { ...fault, targetKey: 'replacement-target' };
    owners = new Map<string, OwnerDiagnostics>([[current.key, liveOwner], [failed.key, { name: failed.name, eligible: 1, samples: [replacement] }]]);
    listeners[0]!(new Set([failed.key]));
    const currentButton = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    currentButton.dataset.inspectIdentity = oldIdentity ?? '';
    currentButton.click();
    expect(inspectFault).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('keeps the parent count, summarizes categories, and displays independent inventory caveats', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const batch: RemoteEnrichmentBatch<LocalGraph> = { ...batchWith([unsuccessful(failed)], { total: 2, pending: 1 }), inventory: { ...inventory, state: 'limited', local: 'limited', reason: 'rows', omittedAdmissions: 2 } };
    controller.update(graph, batch);

    expect(toggle.querySelector('[data-topology-short-summary]')?.textContent).toBe('4 discovered');
    expect(toggle.getAttribute('data-hint')).toContain('no advertised route 1');
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 2 admitted · 1 local');
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toContain('No advertised route 1');
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toContain('Pending: 1');
    expect(panel.querySelector('[data-discovery-caveats]')?.textContent).toContain('additional nodes may be missing');
    expect(panel.querySelector('[data-discovery-caveats]')?.textContent).toContain('Local inventory is incomplete');
    expect(panel.querySelector('[data-discovery-caveats]')?.textContent).toContain('2 admissions omitted');
    controller.dispose();
  });

  it('focuses the heading on open without showing the Close tooltip, while preserving hint interactions', () => {
    const { root, toggle, panel } = setup();
    const unbindHints = bindCanvasHints(root);
    const controller = createDiscoveryPanel(root, () => false);
    try {
      toggle.click();
      const title = panel.querySelector<HTMLHeadingElement>('h2')!;
      const close = panel.querySelector<HTMLButtonElement>('.discovery-close')!;
      expect(title.tabIndex).toBe(-1);
      expect(document.activeElement).toBe(title);
      expect(root.querySelector('[role="tooltip"]')).toBeNull();
      expect(close.getAttribute('aria-label')).toBe('Close discovery details');
      expect(close.getAttribute('data-hint')).toBe('Close');

      close.dispatchEvent(new Event('pointerover', { bubbles: true }));
      expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('Close');
      const pointerOut = new Event('pointerout', { bubbles: true });
      Object.defineProperty(pointerOut, 'relatedTarget', { value: title });
      close.dispatchEvent(pointerOut);
      expect(root.querySelector('[role="tooltip"]')).toBeNull();

      close.focus();
      expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('Close');
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(root.querySelector('[role="tooltip"]')).toBeNull();
      const blurClose = new Event('focusout', { bubbles: true });
      Object.defineProperty(blurClose, 'relatedTarget', { value: title });
      close.dispatchEvent(blurClose);
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(panel.hidden).toBe(true);
      expect(document.activeElement).toBe(toggle);
    } finally {
      controller.dispose();
      unbindHints();
    }
  });

  it('uses cumulative scheduler outcomes for all owners without eligibleRemoteOwners', () => {
    const { root, toggle, panel } = setup();
    const graph = buildLocalGraph({ locals: ['One', 'Two', 'Three', 'Four'].map((name) => ({ name, readState: 'read' as const })) });
    graph.eligibleRemoteOwners = [];
    const unreachable = ownerFromName('Projector');
    const controller = createDiscoveryPanel(root, () => true);
    const liveCounts = { total: 4, pending: 1, read: 1, partial: 0, unsuccessful: 2, unreachable: 1, unresolved: 1, invalid: 0, lookupFailed: 0, noRoute: 0 };
    controller.update(graph, batchWith([unsuccessful(unreachable, 'transport')], liveCounts));
    expect(toggle.querySelector('.discovery-toggle-indicator')?.classList.contains('has-issues')).toBe(true);
    expect(toggle.querySelector('.discovery-toggle-indicator')?.textContent).toContain('2');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 4 admitted · 4 local');
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toContain('Pending: 1');
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toContain('Unreachable: 1');
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toContain('Unresolved: 1');
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).toContain('Projector');
    // Scheduler batches are deltas: an emptied next results array must not erase affected owners.
    controller.update(graph, { ...batchWith([]), counts: liveCounts });
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).toContain('Projector');
    expect(panel.querySelector('[data-discovery-nodes]')?.textContent).toContain('Unreachable during this scan');
    controller.dispose();
  });

  it('closes on Escape and failed locate stays open with concise feedback', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    toggle.click();
    const locateButton = panel.querySelector<HTMLButtonElement>('[data-locate-owner]')!;
    locateButton.click();
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-discovery-feedback]')?.textContent).toBe('Not on map yet');
    expect(locateButton.getAttribute('aria-label')).toContain(failed.name);
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);
    controller.dispose();
  });

  it('ignores unrelated Escape, preserves modal Escape, and dismisses outside pointerdown without restoring focus', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    const unrelated = document.createElement('button');
    unrelated.textContent = 'Other tool';
    root.append(unrelated);
    toggle.click();
    unrelated.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.hidden).toBe(false);
    panel.setAttribute('aria-modal', 'true');
    const modalEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    panel.dispatchEvent(modalEscape);
    expect(modalEscape.defaultPrevented).toBe(false);
    expect(panel.hidden).toBe(false);
    panel.setAttribute('aria-modal', 'false');
    unrelated.focus();
    unrelated.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(unrelated);
    controller.dispose();
  });

  it('closes after successful locate without moving focus away from the inspector', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const locate = vi.fn((key: string) => key === failed.key);
    const controller = createDiscoveryPanel(root, locate);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    toggle.click();
    const inspector = document.createElement('button');
    inspector.textContent = 'Inspector';
    root.append(inspector);
    inspector.focus();
    panel.querySelector<HTMLButtonElement>('[data-locate-owner]')!.click();
    expect(locate).toHaveBeenCalledWith(failed.key);
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(inspector);
    controller.dispose();
  });

  it('bounds the node list and preserves focused row identity across progressive updates', () => {
    const { root, toggle, panel, graph } = setup();
    for (let index = 0; index < 30; index += 1) {
      const owner = ownerFromName(`Remote ${index.toString().padStart(2, '0')}`);
      applyRemoteDiscovery(graph, { owner, lookupState: 'pending' });
    }
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(graph, batchWith([...graph.nodes.values()].filter((node) => node.origin === 'referenced').map((node) => unsuccessful(ownerFromName(node.name)))));
    toggle.click();
    const firstLocate = panel.querySelector<HTMLButtonElement>('[data-locate-owner]')!;
    firstLocate.focus();
    controller.update(graph, batchWith([...graph.nodes.values()].filter((node) => node.origin === 'referenced').map((node) => unsuccessful(ownerFromName(node.name))), { total: 30, unsuccessful: 30, noRoute: 30 }));
    expect(panel.querySelectorAll('[data-locate-owner]')).toHaveLength(12);
    expect(document.activeElement?.getAttribute('data-locate-owner')).toBe(firstLocate.dataset.locateOwner);
    expect(panel.querySelector('[data-discovery-pagination]')).toBeDefined();
    panel.querySelector<HTMLButtonElement>('[data-discovery-next]')!.click();
    expect(panel.querySelectorAll('[data-locate-owner]')).toHaveLength(12);
    expect(panel.querySelector('[data-discovery-page]')?.textContent).toBe('Page 2 of 3');
    controller.dispose();
  });

  it('handles a settled zero-node scan without reporting failure or unreachable nodes', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [] }), { ...emptyBatch(), finish: 'complete' });
    expect(toggle.getAttribute('aria-label')).toContain('0 nodes');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 0 admitted · 0 local');
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toBe('No nodes');
    expect(panel.querySelector('[data-discovery-empty]')?.textContent).toContain('No remote nodes');
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toBe('');
    controller.settle();
    controller.dispose();
  });

  it('announces unavailable inventory rather than an empty scan when neither inventory could be read', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [] }), {
      ...emptyBatch(), finish: 'complete', inventory: { ...inventory, state: 'failed', local: 'unknown', rows: 0, advertised: 0 }
    });

    expect(panel.hidden).toBe(true);
    expect(toggle.getAttribute('aria-label')).toBe('Discovery details: Inventory unavailable');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Inventory unavailable');
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toBe('Inventory unavailable');
    expect(panel.querySelector('[data-discovery-empty]')?.textContent).toBe('The scan could not confirm which nodes are present.');
    expect(panel.querySelector<HTMLElement>('[data-discovery-pagination]')?.hidden).toBe(true);
    controller.dispose();
  });

  it('shows deduplicated saved-history caveats and marks a limited scan without remote issues', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [] }), emptyBatch());
    controller.updateHistoryWarnings([incompleteHistory('scan-limited'), incompleteHistory('scan-limited'), incompleteHistory('assignment-not-cacheable')]);

    expect(toggle.querySelector('.discovery-toggle-indicator')?.textContent).toBe('Limited scan');
    expect(toggle.getAttribute('data-hint')).toContain('Saved history incomplete');
    toggle.click();
    const caveats = panel.querySelector('[data-discovery-caveats]')!;
    expect(caveats.textContent).toContain('The scan skipped some entries');
    expect(caveats.textContent).toContain('Some bindings could not be saved on this device');
    expect(caveats.textContent?.match(/scan skipped/g)).toHaveLength(1);
    expect(panel.querySelector('[data-discovery-legend]')?.textContent).toBe('');
    controller.dispose();
  });

  it('removes its appended glyph on dispose so remount does not duplicate it', () => {
    const { root, toggle, graph } = setup();
    const first = createDiscoveryPanel(root, () => false);
    first.update(graph, batchWith([]));
    expect(toggle.querySelectorAll('.discovery-toggle-indicator')).toHaveLength(1);
    first.dispose();
    expect(toggle.querySelectorAll('.discovery-toggle-indicator')).toHaveLength(0);
    const second = createDiscoveryPanel(root, () => false);
    second.update(graph, batchWith([]));
    expect(toggle.querySelectorAll('.discovery-toggle-indicator')).toHaveLength(1);
    second.dispose();
  });
});

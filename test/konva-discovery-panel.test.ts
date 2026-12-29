import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyRemoteDiscovery, buildLocalGraph, localGraphNodeId, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { createDiscoveryPanel } from '../src/experiments/konva-canvas/discovery-panel';
import { bindCanvasHints } from '../src/experiments/konva-canvas/canvas-controls';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';
import { ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import { incompleteHistory } from '../src/experiments/konva-canvas/remembered-map-model';
import type { AddressDiagnostics, OwnerDiagnostics, TopologyDiagnostics, WiringSample } from '../src/experiments/konva-canvas/topology-diagnostics';
import { addressReasonLabel, addressStateLabel } from '../src/experiments/konva-canvas/topology-presentation';
import { splitSceneCount, type SceneCounts } from '../src/experiments/konva-canvas/scene-counts';
import { ScanMembership } from '../src/experiments/konva-canvas/scan-membership';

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
const interruptedLookup = (owner: ReturnType<typeof ownerFromName>) => ({
  ...unsuccessful(owner), lookupState: 'failed' as const, reason: 'lookup-interrupted' as const
});
const expandFaults = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-issue-faults]:not([hidden]) summary')!.click();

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
  it('controls the coverage collapse from the header without disturbing the map disclosure', () => {
    const { root, toggle, panel, scope } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    toggle.click();
    const info = panel.querySelector<HTMLButtonElement>('header button[data-discovery-info-toggle]')!;
    const coverage = panel.querySelector('nodel-collapse[data-discovery-info]')!;
    const content = panel.querySelector('[data-discovery-info-body]')!;
    expect(info.getAttribute('aria-label')).toBe('Coverage & timing');
    expect(info.getAttribute('aria-controls')).toBe(content.id);
    expect(content.contains(scope)).toBe(true);
    expect(panel.querySelectorAll('[data-discovery-total]')).toHaveLength(1);
    expect(content.querySelector('[data-discovery-total]')).not.toBeNull();
    expect(info.getAttribute('aria-expanded')).toBe('false');
    expect(coverage.querySelector('details')?.open).toBe(false);
    info.focus();
    info.click();
    expect(info.getAttribute('aria-expanded')).toBe('true');
    expect(coverage.querySelector('details')?.open).toBe(true);
    expect(panel.querySelector<HTMLDetailsElement>('[data-map-disclosure] details')?.open).toBe(false);
    expect(document.activeElement).toBe(info);
    info.click();
    expect(info.getAttribute('aria-expanded')).toBe('false');
    expect(coverage.querySelector('details')?.open).toBe(false);
    controller.dispose();
  });

  it('dismisses the warning hint and moves focus to Coverage & timing before hiding a recovered warning', () => {
    const { root, toggle, panel, graph } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const unbindHints = bindCanvasHints(root);
    try {
      toggle.click();
      const warning = panel.querySelector<HTMLElement>('[data-discovery-warnings]')!;
      const summary = warning.querySelector('summary')!;
      const info = panel.querySelector<HTMLElement>('[data-discovery-info-toggle]')!;
      summary.dataset.hint = 'Coverage warning hint';
      summary.focus();
      expect(document.activeElement).toBe(summary);
      expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('Coverage warning hint');
      const recordFocus = vi.fn();
      info.addEventListener('focus', () => { recordFocus(warning.hidden, summary.getAttribute('aria-describedby')); });

      controller.update(graph, emptyBatch());
      expect(recordFocus).toHaveBeenCalledExactlyOnceWith(false, null);
      expect(warning.hidden).toBe(true);
      expect(document.activeElement).toBe(info);
      expect(root.querySelector('[role="tooltip"]')?.textContent).toBe('Inventory scope and check timing');
    } finally {
      controller.dispose();
      unbindHints();
    }
  });

  it('orders collation-equal owners by raw key in either input order, sorting only for a new open snapshot', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const names = ['Alpha', 'Alpha\u200B'];
    const keys = names.map(name => ownerFromName(name).key);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]!.localeCompare(keys[1]!)).toBe(0);
    expect(names[0]!.localeCompare(names[1]!)).toBe(0);
    const collatingStrings = new Set([...names, ...keys]);
    vi.useFakeTimers();
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare');
    const comparisonCount = () => localeCompare.mock.calls.filter(([other]) => collatingStrings.has(other)).length;
    try {
      const summaries = vi.fn();
      controller.subscribeSummary(summaries);
      let notify: (keys: ReadonlySet<string>) => void = () => undefined;
      for (const order of [[0, 1], [1, 0]]) {
        const owners = new Map<string, OwnerDiagnostics>(order.map(index => [keys[index]!, { name: names[index]!, eligible: 0, samples: [], presence: 'lost' }]));
        const model: TopologyDiagnostics = { owners, background: false, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
          refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { notify = listener; return () => undefined; } };
        const before = comparisonCount();
        controller.bindDiagnostics(model, () => false);
        expect(controller.getSummary()?.issues).toHaveLength(2);
        expect(summaries).toHaveBeenLastCalledWith(controller.getSummary());
        expect(toggle.querySelector('[data-discovery-issue-count] b')?.textContent).toBe('2');
        expect(comparisonCount()).toBe(before);

        toggle.click();
        expect([...panel.querySelectorAll('[data-issue-list] > li')].map(row => row.getAttribute('data-owner-key'))).toEqual(keys);
        const afterOpen = comparisonCount();
        expect(afterOpen).toBeGreaterThan(before);
        controller.setFilterState({ filter: 'discovery' });
        notify(new Set());
        vi.advanceTimersByTime(30_000);
        controller.close();
        toggle.click();
        expect(comparisonCount()).toBe(afterOpen);
        controller.close();
      }
    } finally {
      controller.dispose();
      localeCompare.mockRestore();
      vi.useRealTimers();
    }
  });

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
    controller.update(graph, { ...emptyBatch(), refresh: true }, members, new Map(), members);
    controller.updateScene(scene(1));
    toggle.click();
    const total = panel.querySelector('[data-discovery-total]')!;
    expect(total.textContent).toBe('1 on map · 2 in scan · 2 local · 0 other');
    const values = vi.spyOn(graph.nodes, 'values');
    controller.updateScene(scene(2));
    expect(total.textContent).toBe('2 on map · 2 in scan · 2 local · 0 other');
    controller.updateScene(scene(3, 1));
    expect(total.textContent).toBe('3 on map · 2 in scan · 2 local · 0 other');
    toggle.click();
    toggle.click();
    expect(total.textContent).toBe('3 on map · 2 in scan · 2 local · 0 other');
    expect(values).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('labels the full scan separately from shown nodes in coverage details', () => {
    const { root, toggle, panel } = setup();
    const graph = buildLocalGraph({ locals: Array.from({ length: 46 }, (_, index) => ({ name: `Node${index}`, readState: 'read' as const })) });
    const controller = createDiscoveryPanel(root, () => false);
    controller.updateScene(scene(2));
    controller.update(graph, emptyBatch());
    toggle.click();
    expect(panel.querySelector('[data-discovery-info-body] [data-discovery-total]')?.textContent)
      .toBe('2 on map · 46 in scan · 46 local · 0 other');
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
    const row = panel.querySelector('[data-issue-list]')!;
    expect(row.textContent).toContain(addressStateLabel(address.state));
    expect(row.textContent).toContain(addressReasonLabel(address.reason));
    expect(row.textContent).not.toMatch(/checked|private\.example/);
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
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-issue-list] > li')];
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
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('No longer discovered');
    expect(panel.querySelector('[data-inspect-owner]')).toBeNull();
    expandFaults(panel);
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Missing action point');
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
    expect(toggle.querySelector('[data-discovery-issue-count] b')?.textContent).toBe('1');
    const returning = { ...graph, nodes: new Map([...graph.nodes].filter(([, node]) => node.key !== failed.key)) };
    controller.update(returning, { ...batchWith([unsuccessful(failed)]), refresh: true });
    toggle.click();
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toContain(failed.name);
    controller.update(graph, batchWith([unsuccessful(failed)]));
    controller.update(graph, batchWith([{ ...unsuccessful(failed), outcome: 'read' as const, prepared: graph }]));
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toContain(failed.name);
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
    controller.update(graph, batchWith([unsuccessful(failed)]), new Set(['healthy-current', failed.key]));
    toggle.click();
    expect(panel.querySelectorAll(`[data-locate-owner="${failed.key}"]`)).toHaveLength(1);
    expect(panel.querySelectorAll('[data-issue-list] > li')).toHaveLength(4);
    expect(panel.querySelector('[data-issue-count]')?.textContent).toBe('4 affected nodes');
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('No longer discovered');
    expandFaults(panel);
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Missing action point');
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toMatch(/Saved only|Last confirmed discovery|Healthy current/);
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Inspection unavailable');
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Not seen on last check');
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Not discovered');
    expect(panel.querySelector('[data-diagnostics-summary]')?.textContent).toContain('Binding checks 3/3');
    panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!.click();
    expect(inspectFault).toHaveBeenCalledWith(failed.key, fault);
    controller.dispose();
  });

  it('exposes typed Partial, Failed-reason, and Faults subsets with a reset', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const partial = ownerFromName('Partial node');
    const partialResult = { owner: partial, outcome: 'partial' } as RemoteEnrichmentBatch<LocalGraph>['results'][number];
    const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const model: TopologyDiagnostics = { owners: new Map([[failed.key, { name: failed.name, eligible: 1, samples: [fault] }]]), background: true,
      scanning: false, lastInventory: 90, lastPass: 100, complete: true, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const controller = createDiscoveryPanel(root, () => false);
    controller.bindDiagnostics(model, () => false);
    controller.update(graph, batchWith([partialResult, unsuccessful(failed)]));
    toggle.click();
    panel.querySelector<HTMLButtonElement>('[data-issue-filter="partial"]')!.click();
    expect(controller.getFilterState()).toEqual({ filter: 'partial' });
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain(partial.name);
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toContain(failed.name);
    panel.querySelector<HTMLButtonElement>('[data-issue-filter="failed"]')!.click();
    expect(panel.querySelector('[data-failure-breakdown]')?.textContent).toContain('No route 1');
    panel.querySelector<HTMLButtonElement>('[data-failure-reason="noRoute"]')!.click();
    expect(controller.getFilterState()).toEqual({ filter: 'failed', failureReason: 'noRoute' });
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain(failed.name);
    panel.querySelector<HTMLButtonElement>('[data-issue-filter="bindings"]')!.click();
    expect(controller.getFilterState()).toEqual({ filter: 'bindings' });
    expandFaults(panel);
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Missing action point');
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toContain(partial.name);
    panel.querySelector<HTMLButtonElement>('[data-clear-issue-filter]')!.click();
    expect(controller.getFilterState()).toEqual({ filter: 'all' });
    controller.dispose();
  });

  it.each(['address', 'presence'] as const)('keeps the exact binding fault when an owner also has %s diagnostics', (kind) => {
    const { root, toggle, panel, graph, failed } = setup();
    const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const evidence: Partial<OwnerDiagnostics> = kind === 'address'
      ? { address: { state: 'conflict', reason: 'configuration-disagreement', alternatives: [] } }
      : { presence: 'missing' };
    const owner: OwnerDiagnostics = { ...evidence, name: failed.name, eligible: 1, samples: [fault] };
    const model: TopologyDiagnostics = { owners: new Map([[failed.key, owner]]), background: true,
      scanning: false, lastInventory: 90, lastPass: 100, complete: true, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const inspect = vi.fn(() => true);
    const controller = createDiscoveryPanel(root, () => false);
    controller.bindDiagnostics(model, inspect);
    controller.update(graph, emptyBatch(), new Set([failed.key]), new Map([[failed.key, 'read']]));
    toggle.click();
    expect(panel.querySelectorAll('[data-issue-list] [data-locate-owner]')).toHaveLength(1);
    const faults = panel.querySelector<HTMLButtonElement>('[data-health-tile="faults"]')!;
    expect(faults.querySelector('[data-health-value]')?.textContent).toBe('1');
    faults.click();
    expect(faults.getAttribute('aria-pressed')).toBe('true');
    expect(panel.querySelectorAll('[data-issue-list] > li')).toHaveLength(1);
    expect(panel.querySelector('[data-issue-list] [data-locate-owner]')).not.toBeNull();
    expect(panel.querySelector('[data-issue-empty]')?.textContent).toBe('');
    expandFaults(panel);
    panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!.click();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(failed.key, fault);
    controller.dispose();
  });

  it('publishes typed amber and red owner totals while closed and exposes disabled modes', () => {
    const { root, graph, failed } = setup();
    const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const owners = new Map<string, OwnerDiagnostics>([[failed.key, { name: failed.name, presence: 'lost', eligible: 1, samples: [fault] }]]);
    const model: TopologyDiagnostics = { owners, background: true, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const controller = createDiscoveryPanel(root, () => false, { refreshEnabled: false, healthEnabled: false });
    const summaries: ReturnType<typeof controller.getSummary>[] = [];
    controller.subscribeSummary(summary => summaries.push(summary));
    controller.bindDiagnostics(model, () => false);
    controller.update(graph, emptyBatch(), new Set([failed.key]));
    const summary = controller.getSummary()!;
    expect(summary.health.mode).toBe('refresh-disabled');
    expect(summary.issues).toEqual([{ key: failed.key, name: failed.name, discovery: true, faults: 1 }]);
    expect(summaries.at(-1)).toBe(summary);
    controller.setModes({ refreshEnabled: true, healthEnabled: false, paused: true });
    expect(controller.getSummary()?.health.mode).toBe('health-disabled');
    controller.setModes({ refreshEnabled: true, healthEnabled: true, paused: true });
    expect(controller.getSummary()?.health.mode).toBe('paused');
    controller.dispose();
  });

  it('shows accepted eligible health counts before the pass completes', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const owners = new Map<string, OwnerDiagnostics>();
    let notify: (keys: ReadonlySet<string>) => void = () => undefined;
    const model: TopologyDiagnostics = { owners, background: true, scanning: true, complete: false, lastInventory: 90, lastPass: undefined,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { notify = listener; return () => undefined; } };
    const controller = createDiscoveryPanel(root, () => false);
    try {
      controller.update(graph, emptyBatch(), new Set([failed.key]), new Map([[failed.key, 'read']]));
      controller.bindDiagnostics(model, () => false);
      toggle.click();
      const health = panel.querySelector<HTMLElement>('[data-discovery-health]')!;
      const values = () => [...health.querySelectorAll('[data-health-value]')].map(value => value.textContent);
      expect(health.dataset.mode).toBe('loading');
      expect(values()).toEqual(['—', '—', '—']);

      owners.set(failed.key, { name: failed.name, eligible: 1, samples: [fault] });
      notify(new Set([failed.key]));
      expect(model.complete).toBe(false);
      expect(toggle.getAttribute('aria-busy')).toBe('true');
      expect(toggle.querySelector('[data-discovery-fault-count] b')?.textContent).toBe('1');
      expect(health.dataset.mode).toBe('available');
      expect(values()).toEqual(['0', '0', '1']);
      expect(health.getAttribute('aria-label')).toContain('1 fault');
      panel.querySelector<HTMLButtonElement>('[data-health-tile="faults"]')!.click();
      expect(panel.querySelector('[data-issue-list] > li')?.getAttribute('data-owner-key')).toBe(failed.key);
    } finally { controller.dispose(); }
  });

  it('keeps focused toolbar help current and exposes scope, age, disabled, and rolling-busy state', () => {
    const { root, toggle } = setup();
    let notify: (keys: ReadonlySet<string>) => void = () => undefined;
    const model: TopologyDiagnostics = { owners: new Map(), background: true, scanning: false, lastInventory: Date.now(), lastPass: Date.now(), complete: true,
      healthEnabled: false, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { notify = listener; return () => undefined; } };
    const controller = createDiscoveryPanel(root, () => false, { healthEnabled: false });
    const clearHints = bindCanvasHints(root);
    controller.bindDiagnostics(model, () => false);
    toggle.focus();
    expect(root.querySelector('[role="tooltip"]')?.textContent).toContain('HTTP advertisements only');
    expect(root.querySelector('[role="tooltip"]')?.textContent).toContain('Binding health checks disabled');
    expect(root.querySelector('[role="tooltip"]')?.textContent).toContain('Last inventory');
    const scanning = Object.assign(model, { scanning: true });
    notify(new Set());
    expect(scanning.scanning).toBe(true);
    expect(toggle.getAttribute('aria-busy')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toContain('refresh in progress');
    expect(root.querySelector('[role="tooltip"]')?.textContent).toContain('Background refresh in progress');
    expect(toggle.getAttribute('aria-describedby')).toBe(root.querySelector('[role="tooltip"]')?.id);
    clearHints();
    controller.dispose();
  });

  it('refreshes closed toggle help on focus and hover after hours without an idle timer', () => {
    const { root, toggle, panel, graph, failed } = setup();
    vi.useFakeTimers();
    const clearHints = bindCanvasHints(root);
    const controller = createDiscoveryPanel(root, () => false);
    try {
      const fault: WiringSample = { kind: 'action', alias: 'start', targetKey: failed.key, endpoint: 'Run', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: Date.now() };
      const owners = new Map<string, OwnerDiagnostics>([[failed.key, { name: failed.name, presence: 'missing', eligible: 1, samples: [fault] }]]);
      controller.update(graph, emptyBatch(), new Set([failed.key]), new Map([[failed.key, 'read']]));
      controller.bindDiagnostics({ owners, background: false, scanning: false, complete: true, lastInventory: Date.now(), lastPass: Date.now(),
        refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined }, () => false);
      controller.setModes({ refreshEnabled: true, healthEnabled: true, paused: true });
      const hint = () => root.querySelector('[role="tooltip"]')?.textContent;
      const advanceHours = (hours: number) => vi.advanceTimersByTime(hours * 3_600_000);

      advanceHours(3);
      expect(vi.getTimerCount()).toBe(0);
      toggle.focus();
      expect(hint()).toContain('Last inventory 3h ago; last pass 3h ago');
      expect(hint()).toContain('1 node');
      expect(hint()).toContain('1 discovery or inspection issue');
      expect(hint()).toContain('1 faulty binding');

      advanceHours(1);
      window.dispatchEvent(new Event('focus'));
      expect(document.activeElement).toBe(toggle);
      expect(hint()).toContain('Last inventory 4h ago; last pass 4h ago');
      expect(root.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
      expect(toggle.getAttribute('aria-describedby')).toBe(root.querySelector('[role="tooltip"]')?.id);

      toggle.blur();
      advanceHours(1);
      toggle.querySelector('svg')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
      expect(hint()).toContain('Last inventory 5h ago; last pass 5h ago');
      expect(panel.hidden).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.dispose();
      clearHints();
      vi.useRealTimers();
    }
  });

  it('moves only interrupted startup lookups to pending and keeps that correction on delta replay', () => {
    const { root, toggle, graph, failed } = setup();
    const other = ownerFromName('Lookup timeout');
    applyRemoteDiscovery(graph, { owner: other, lookupState: 'pending' });
    const controller = createDiscoveryPanel(root, () => false);
    const timeout = { ...interruptedLookup(other), reason: 'lookup-timeout' as const };
    const batch = { ...batchWith([interruptedLookup(failed), timeout], { lookupFailed: 2 }), uiDestinations: new Map() };
    const before = { ...batch.counts };
    for (const delta of [batch, batch, { ...batch, results: [] }]) {
      controller.update(graph, delta);
      expect(controller.getSummary()?.scan).toMatchObject({ read: 0, pending: 1, lookupFailed: 1 });
      expect(controller.getSummary()?.issues.map(row => row.key)).toEqual([other.key]);
      expect(toggle.querySelector('[data-discovery-issue-count] b')?.textContent).toBe('1');
    }
    expect(batch.counts).toEqual(before);
    controller.update(graph, { ...batchWith([timeout], { lookupFailed: 1 }), uiDestinations: new Map() });
    expect(controller.getSummary()?.scan).toMatchObject({ read: 0, pending: 1, lookupFailed: 1 });
    expect(controller.getSummary()?.issues.map(row => row.key)).toEqual([other.key]);
    controller.dispose();
  });

  it('does not promote pending rolling work to an issue from generic unavailability', () => {
    const { root, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const owner: OwnerDiagnostics = { name: failed.name, eligible: 0, samples: [], unavailable: true,
      address: { state: 'no-readable-configuration', reason: 'read-failed', alternatives: [] } };
    const owners = new Map([[failed.key, owner]]);
    const changed = new Set([failed.key]);
    let notify: (keys: ReadonlySet<string>) => void = () => undefined;
    const model: TopologyDiagnostics = { owners, background: true, scanning: false, lastInventory: undefined, lastPass: 100, complete: false,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { notify = listener; return () => undefined; } };
    controller.bindDiagnostics(model, () => false);
    const members = new Set([failed.key]);
    const batch = { ...batchWith([interruptedLookup(failed)], { lookupFailed: 1 }), refresh: true as const };
    controller.update(graph, batch, members, new Map([[failed.key, 'pending']]));
    expect(controller.getSummary()).toMatchObject({ scan: { pending: 1, lookupFailed: 0 }, issues: [] });
    notify(changed);
    expect(controller.getSummary()?.issues).toEqual([]);
    controller.update(graph, { ...batch, results: [unsuccessful(failed)] }, members, new Map([[failed.key, 'pending']]));
    expect(controller.getSummary()).toMatchObject({ scan: { pending: 1, noRoute: 0 }, issues: [] });
    owners.set(failed.key, { ...owner, presence: 'lost' });
    notify(changed);
    expect(controller.getSummary()?.issues).toEqual([{ key: failed.key, name: failed.name, discovery: true, faults: 0 }]);
    controller.dispose();
  });

  it('uses the accepted ledger local subset and does not infer outcomes from the graph', () => {
    const { root } = setup();
    const ledger = new ScanMembership();
    const local = ownerFromName('Unpublished');
    ledger.local({ owners: [{ name: local.name, key: 'unpublished', localPathName: local.name, status: 'unread', reason: 'unfinished' }],
      inventory: { state: 'complete', discardedRows: 0 } });
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [{ name: 'Retired', readState: 'read' }] }),
      { ...emptyBatch(), refresh: true, counts: ledger.counts }, ledger.members, ledger.presentationOutcomes, ledger.localMembers);
    expect(controller.getSummary()?.scan).toMatchObject({ admitted: 1, local: 1, read: 0, pending: 1 });
    controller.dispose();
  });

  it('progressively reveals every fault in a single owner disclosure with a bounded batch', () => {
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
    expect(inspectButtons()).toHaveLength(0);
    expandFaults(panel);
    expect(inspectButtons()).toHaveLength(6);
    const first = inspectButtons()[0];
    const more = panel.querySelector<HTMLButtonElement>('[data-issue-show-more]')!;
    more.focus();
    for (const expected of [12, 18, 24, 25]) {
      more.click();
      expect(inspectButtons()).toHaveLength(expected);
      expect(inspectButtons()[0]).toBe(first);
      expect(document.activeElement).toBe(expected === 25 ? inspectButtons()[24] : more);
    }
    expect(new Set(inspectButtons().map(button => button.dataset.inspectAlias)).size).toBe(samples.length);
    expect(panel.querySelector<HTMLElement>('[data-issue-pagination]')?.hidden).toBe(true);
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
    expect(panel.querySelector('[data-issue-list]')?.textContent).not.toContain('Current live node');
    expandFaults(panel);
    const first = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    first.focus();
    listeners[0]!(new Set([failed.key]));
    expect(panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')).toBe(first);
    expect(document.activeElement).toBe(first);
    const replacement: WiringSample = { ...fault, targetKey: 'replacement-target', endpoint: 'Replaced' };
    owners = new Map<string, OwnerDiagnostics>([[current.key, liveOwner], [failed.key, { name: failed.name, eligible: 1, samples: [replacement] }]]);
    first.click(); // The live model has changed but the DOM hasn't been notified yet.
    expect(inspectFault).not.toHaveBeenCalled();
    expect(panel.querySelector('[data-discovery-feedback]')?.textContent).toContain('no longer current');
    listeners[0]!(new Set([failed.key]));
    const currentButton = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    expect(currentButton).not.toBe(first);
    expect(document.activeElement).toBe(panel.querySelector('[data-issue-faults] summary'));
    first.click();
    expect(inspectFault).not.toHaveBeenCalled();
    currentButton.click();
    expect(inspectFault).toHaveBeenCalledExactlyOnceWith(failed.key, replacement);
    controller.dispose();
  });

  it('reuses the focused canonical assignment and resolves its latest accepted sample', () => {
    const { root, toggle, panel, failed } = setup();
    const fault: WiringSample = { kind: 'event', alias: 'Power Mode', targetKey: failed.key, endpoint: 'State Change', state: 'MissingEventPoint', status: 'fault', reason: 'Missing event point', fault: true, checkedAt: 100 };
    const owners = new Map([[failed.key, { name: failed.name, eligible: 1, samples: [fault] }]]);
    let notify: (keys: ReadonlySet<string>) => void = () => undefined;
    const model: TopologyDiagnostics = { owners, background: false, scanning: false, lastInventory: 90, lastPass: 100, complete: true,
      refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { notify = listener; return () => undefined; } };
    const inspect = vi.fn(() => true);
    const controller = createDiscoveryPanel(root, () => false);
    controller.bindDiagnostics(model, inspect);
    toggle.click();
    expandFaults(panel);
    const control = panel.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
    control.focus();
    const current = { ...fault, alias: 'power-mode', endpoint: 'state-change', checkedAt: 200 };
    owners.set(failed.key, { name: failed.name, eligible: 1, samples: [current] });
    notify(new Set([failed.key]));
    expect(panel.querySelector('[data-inspect-owner]')).toBe(control);
    expect(document.activeElement).toBe(control);
    control.click();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(failed.key, current);
    controller.dispose();
  });

  it('updates only named owners, keeps the issue DOM idle on global/age/scene updates and resubscribes on resume', () => {
    vi.useFakeTimers();
    const startAge = vi.spyOn(globalThis, 'setInterval');
    const stopAge = vi.spyOn(globalThis, 'clearInterval');
    const { root, toggle, panel, failed } = setup();
    const fault: WiringSample = { kind: 'action', alias: 'Run', targetKey: failed.key, endpoint: 'Start', state: 'MissingActionPoint', status: 'fault', reason: 'Missing action point', fault: true, checkedAt: 100 };
    const owner = { name: 'Same label', presence: 'lost' as const, eligible: 1, samples: [fault] };
    const owners = new Map([[failed.key, owner], ['same-label', owner]]);
    const ownerRead = vi.spyOn(owners, 'get');
    const listeners: ((changed: ReadonlySet<string>) => void)[] = [];
    const stop = vi.fn();
    const refresh = vi.fn();
    const model: TopologyDiagnostics = { owners, background: false, scanning: false, lastInventory: Date.now(), lastPass: Date.now(), complete: true,
      refresh, inspect: vi.fn(), setBackground: vi.fn(), subscribe(listener) { listeners.push(listener); return stop; } };
    const inspect = vi.fn(() => false);
    const controller = createDiscoveryPanel(root, () => false);
    const observer = new MutationObserver(() => undefined);
    try {
      controller.bindDiagnostics(model, inspect);
      toggle.click();
      controller.setFilterState({ filter: 'bindings' });
      const list = panel.querySelector('[data-issue-list]')!;
      expect([...list.children].map(row => row.getAttribute('data-owner-key'))).toEqual(['same-label', failed.key].sort((a, b) => a.localeCompare(b)));
      expandFaults(panel);
      const control = list.querySelector<HTMLButtonElement>('[data-inspect-owner]')!;
      const key = control.dataset.inspectOwner!;
      const otherKey = key === failed.key ? 'same-label' : failed.key;
      control.focus();
      panel.scrollTop = 123;
      observer.observe(list, { childList: true, attributes: true, subtree: true });
      ownerRead.mockClear();
      listeners[0]!(new Set());
      controller.updateScene(scene(1));
      vi.advanceTimersByTime(30_000);
      expect(panel.querySelector('[data-discovery-timing]')?.textContent).toContain('30s ago');
      expect(ownerRead).not.toHaveBeenCalled();
      expect(observer.takeRecords()).toEqual([]);

      const scanning = Object.assign(model, { scanning: true });
      const refreshButton = panel.querySelector<HTMLButtonElement>('[data-refresh-topology]')!;
      refreshButton.focus();
      listeners[0]!(new Set());
      expect(scanning.scanning).toBe(true);
      expect(refreshButton.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(refreshButton);
      refreshButton.click();
      expect(refresh).not.toHaveBeenCalled();

      control.focus();
      owners.set(otherKey, { ...owner, presence: 'lost', samples: [{ ...fault, checkedAt: 200 }] });
      listeners[0]!(new Set([otherKey]));
      expect(ownerRead.mock.calls.every(([readKey]) => readKey === otherKey)).toBe(true);
      expect(document.activeElement).toBe(control);
      expect(panel.scrollTop).toBe(123);
      expect(observer.takeRecords()).toEqual([]);

      controller.suspend();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(startAge).toHaveBeenCalledTimes(1);
      expect(stopAge).toHaveBeenCalledExactlyOnceWith(startAge.mock.results[0]?.value);
      expect(panel.hidden).toBe(true);
      owners.delete(key);
      listeners[0]!(new Set([key])); // Even an already queued notification is inert.
      control.click();
      toggle.click();
      expect(inspect).not.toHaveBeenCalled();
      expect(panel.hidden).toBe(true);
      expect(observer.takeRecords()).toEqual([]);

      controller.resume();
      expect(listeners).toHaveLength(2);
      expect(controller.getSummary()?.issues.map(row => row.key)).toEqual([otherKey]);
      expect(observer.takeRecords()).toEqual([]);
      toggle.click();
      expect(controller.getFilterState()).toEqual({ filter: 'bindings' });
      expect(list.children).toHaveLength(1);
      expect(list.querySelector('[data-inspect-owner]')).toBeNull();
      expect(document.activeElement).toBe(panel.querySelector('h2'));
      controller.dispose();
      expect(stop).toHaveBeenCalledTimes(2);
      expect(startAge).toHaveBeenCalledTimes(2);
      expect(stopAge).toHaveBeenLastCalledWith(startAge.mock.results[1]?.value);
    } finally {
      observer.disconnect();
      controller.dispose();
      startAge.mockRestore();
      stopAge.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the parent count, summarizes categories, and displays independent inventory caveats', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const batch: RemoteEnrichmentBatch<LocalGraph> = { ...batchWith([unsuccessful(failed)], { total: 2, pending: 1 }), inventory: { ...inventory, state: 'limited', local: 'limited', reason: 'rows', omittedAdmissions: 2 } };
    controller.update(graph, batch);

    expect(toggle.querySelector('[data-topology-short-summary]')).toBeNull();
    expect(toggle.querySelector('[data-discovery-scan-count] b')?.textContent).toBe('2');
    expect(toggle.getAttribute('data-issue-hint')).toContain('no advertised route 1');
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 2 in scan · 1 local · 1 other');
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toContain('No advertised route 1');
    expect(panel.querySelector('[data-discovery-inspection]')?.getAttribute('aria-label')).toContain('pending');
    expect(panel.querySelector<HTMLElement>('[data-discovery-pending]')).toMatchObject({ textContent: '1 pending', hidden: false });
    expect(panel.querySelector('[data-failed-value]')?.textContent).toBe('1');
    expect(panel.querySelector('[data-discovery-warning-body]')?.textContent).toContain('additional nodes may be missing');
    expect(panel.querySelector('[data-discovery-warning-body]')?.textContent).toContain('Local inventory is incomplete');
    expect(panel.querySelector('[data-discovery-warning-body]')?.textContent).toContain('2 admissions omitted');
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
    expect(toggle.querySelector<HTMLElement>('[data-discovery-issue-count]')?.hidden).toBe(false);
    expect(toggle.querySelector('[data-discovery-issue-count] b')?.textContent).toBe('1');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 4 in scan · 4 local · 0 other');
    expect(panel.querySelector('[data-discovery-inspection]')?.getAttribute('aria-label')).toContain('2 failed, 1 pending');
    expect(panel.querySelector<HTMLElement>('[data-failure-breakdown]')?.hidden).toBe(true);
    panel.querySelector<HTMLButtonElement>('[data-issue-filter="failed"]')!.click();
    expect(panel.querySelector<HTMLElement>('[data-failure-breakdown]')?.hidden).toBe(false);
    expect(panel.querySelector('[data-failure-breakdown]')?.textContent).toContain('Unreachable 1');
    expect(panel.querySelector('[data-failure-breakdown]')?.textContent).toContain('Blocked / unresolved 1');
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Projector');
    // Scheduler batches are deltas: an emptied next results array must not erase affected owners.
    controller.update(graph, { ...batchWith([]), counts: liveCounts });
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Projector');
    expect(panel.querySelector('[data-issue-list]')?.textContent).toContain('Unreachable during this scan');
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
    expect(panel.querySelector('[data-discovery-feedback]')?.textContent).toContain('Not on map yet');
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
    panel.querySelector<HTMLButtonElement>('[data-issue-name]')!.click();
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
    expect(panel.querySelectorAll('[data-issue-pagination]')).toHaveLength(1);
    panel.querySelector<HTMLButtonElement>('[data-issue-next]')!.click();
    expect(panel.querySelectorAll('[data-locate-owner]')).toHaveLength(12);
    expect(panel.querySelector('[data-issue-page]')?.textContent).toBe('Page 2 of 3');
    controller.dispose();
  });

  it('handles a settled zero-node scan without reporting failure or unreachable nodes', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [] }), { ...emptyBatch(), finish: 'complete' });
    expect(toggle.getAttribute('aria-label')).toContain('0 nodes');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Map unavailable · 0 in scan · 0 local · 0 other');
    expect(panel.querySelector<HTMLElement>('[data-discovery-inventory-status]')?.hidden).toBe(true);
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toBe('No nodes');
    expect(panel.querySelector('[data-issue-empty]')?.textContent).toContain('No nodes to inspect');
    expect(panel.querySelector('[data-discovery-inspection]')?.getAttribute('aria-label')).toContain('0 failed');
    expect(panel.querySelector<HTMLElement>('[data-discovery-pending]')?.hidden).toBe(true);
    controller.settle();
    controller.dispose();
  });

  it('marks settled unknown local coverage as limited even with refresh off and no pending nodes', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false, { refreshEnabled: false });
    try {
      const batch = { ...emptyBatch(), inventory: { ...inventory, local: 'unknown' as const } };
      controller.update(buildLocalGraph({ locals: [] }), batch);
      toggle.click();
      const empty = panel.querySelector('[data-issue-empty]');
      expect(empty?.textContent).toContain('Still checking');
      controller.settle();
      expect(toggle.querySelector<HTMLElement>('[data-discovery-scan-count]')?.dataset.coverage).toBe('limited');
      expect(toggle.getAttribute('aria-label')).toContain('coverage limited');
      expect(empty?.textContent).toContain('coverage is incomplete');
      expect(empty?.textContent).not.toContain('Still checking');
    } finally { controller.dispose(); }
  });

  it('distinguishes active pending work from residual uninspected nodes when the scan settles', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false, { refreshEnabled: false });
    try {
      const batch = { ...emptyBatch(), inventory: { ...inventory, state: 'pending' as const } };
      controller.update(graph, batch, new Set([failed.key]));
      toggle.click();
      const empty = panel.querySelector('[data-issue-empty]');
      const pending = panel.querySelector('[data-discovery-pending]');
      const caveats = panel.querySelector('[data-discovery-warning-body]');
      expect(empty?.textContent).toContain('Still checking');
      expect(pending?.textContent).toBe('1 pending');
      expect(caveats?.textContent).toContain('still being collected');
      controller.settle();
      expect(controller.getSummary()?.scan).toMatchObject({ pending: 1, unreachable: 0 });
      expect(empty?.textContent).toContain('coverage is incomplete');
      expect(pending?.textContent).toBe('1 not inspected');
      expect(caveats?.textContent).not.toContain('still being collected');
      expect(toggle.getAttribute('aria-busy')).toBe('false');
      controller.update(graph, emptyBatch(), new Set([failed.key]), new Map([[failed.key, 'read']]));
      expect(pending).toHaveProperty('hidden', true);
      expect(empty?.textContent).toBe('No known discovery or binding issues.');
    } finally { controller.dispose(); }
  });

  it('announces unavailable inventory rather than an empty scan when neither inventory could be read', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const diagnostics: TopologyDiagnostics = { owners: new Map(), background: true, scanning: false,
      lastInventory: undefined, lastPass: 100, complete: false, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    controller.bindDiagnostics(diagnostics, () => false);
    const graph = buildLocalGraph({ locals: [] });
    const unbindHints = bindCanvasHints(root);
    controller.update(graph, {
      ...emptyBatch(), finish: 'complete', inventory: { ...inventory, state: 'failed', local: 'unknown', rows: 0, advertised: 0 }
    });

    expect(panel.hidden).toBe(true);
    expect(controller.getSummary()?.health.mode).toBe('unavailable');
    expect(toggle.getAttribute('aria-label')).toBe('Discovery details: Inventory unavailable');
    expect(toggle.dataset.hintNodes).toBe('Inventory unavailable');
    toggle.focus();
    expect(root.querySelector('.canvas-control-tooltip-count')?.textContent).toBe('Inventory unavailable');
    toggle.click();
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toBe('Inventory unavailable');
    const notice = panel.querySelector<HTMLElement>('[data-discovery-inspection] [data-discovery-inventory-status]');
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toBe('Inventory unavailable');
    expect(panel.querySelector('[data-discovery-strip]')?.getAttribute('aria-label')).toBe('Inventory unavailable');
    expect(panel.querySelector('[data-issue-empty]')?.textContent).toBe('The scan could not confirm which nodes are present.');
    expect(panel.querySelector<HTMLElement>('[data-issue-pagination]')?.hidden).toBe(true);
    controller.bindDiagnostics({ ...diagnostics, scanning: true }, () => false);
    expect(toggle.getAttribute('aria-label')).toBe('Discovery details: Inventory unavailable, refresh in progress');
    controller.bindDiagnostics(diagnostics, () => false);
    controller.update(graph, { ...emptyBatch(), finish: 'complete' });
    expect(controller.getSummary()?.health.mode).toBe('no-eligible-bindings');
    expect(notice?.hidden).toBe(true);
    unbindHints();
    controller.dispose();
  });

  it('shows deduplicated saved-history caveats and marks a limited scan without remote issues', () => {
    const { root, toggle, panel } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    controller.update(buildLocalGraph({ locals: [] }), emptyBatch());
    controller.updateHistoryWarnings([incompleteHistory('scan-limited'), incompleteHistory('scan-limited'), incompleteHistory('assignment-not-cacheable')]);

    expect(toggle.querySelector<HTMLElement>('[data-discovery-scan-count]')?.dataset.coverage).toBe('limited');
    expect(toggle.getAttribute('data-hint')).toContain('Saved history has coverage warnings');
    toggle.click();
    const caveats = panel.querySelector('[data-discovery-warning-body]')!;
    expect(caveats.textContent).toContain('The scan skipped some entries');
    expect(caveats.textContent).toContain('Some bindings could not be saved on this device');
    expect(caveats.textContent?.match(/scan skipped/g)).toHaveLength(1);
    expect(panel.querySelector<HTMLElement>('[data-failure-breakdown]')?.hidden).toBe(true);
    controller.dispose();
  });

  it('publishes compact discovery tooltip fields and refreshes them with scan state', () => {
    const { root, toggle, graph } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const unbindHints = bindCanvasHints(root);
    try {
      controller.update(graph, batchWith([unsuccessful(ownerFromName('Faulty'))]));
      expect(toggle.dataset.hintFormat).toBe('discovery');
      expect(toggle.dataset.hintNodes).toMatch(/\d+ nodes?/);
      expect(toggle.dataset.hintIssues).toBe('1 warning');
      expect(toggle.dataset.hintInventory).toBe('complete');
      toggle.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(root.querySelector('.canvas-control-tooltip-count')?.textContent).toBe(toggle.dataset.hintNodes);
      controller.updateHistoryWarnings([incompleteHistory('scan-limited')]);
      expect(toggle.dataset.hintWarnings).toContain('Coverage incomplete');
      expect(root.querySelector('.canvas-control-tooltip-warnings')?.textContent).toContain('Coverage incomplete');
    } finally {
      controller.dispose();
      unbindHints();
    }
  });

  it('hides the interactive discovery tooltip before opening its panel', () => {
    const { root, toggle, panel, graph } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const unbindHints = bindCanvasHints(root);
    try {
      controller.update(graph, emptyBatch());
      toggle.focus();
      expect(root.querySelector('.canvas-control-tooltip-discovery')).not.toBeNull();
      toggle.click();
      expect(panel.hidden).toBe(false);
      expect(root.querySelector('.canvas-control-tooltip-discovery')).toBeNull();
    } finally {
      controller.dispose();
      unbindHints();
    }
  });

  it('shows the retained count and failed inventory in both Discovery tooltip presentations', () => {
    const { root, toggle } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const unbindHints = bindCanvasHints(root);
    try {
      const graph = buildLocalGraph({ locals: [{ name: 'Retained', readState: 'read', actions: [], events: [] }] });
      controller.update(graph, emptyBatch());
      toggle.focus();
      const tooltip = root.querySelector('[role="tooltip"]')!;
      controller.update(graph, {
        ...emptyBatch(), finish: 'complete', inventory: { ...inventory, state: 'failed', local: 'unknown', rows: 0, advertised: 0 }
      });
      expect(root.querySelector('[role="tooltip"]')).toBe(tooltip);
      expect(tooltip.querySelector('.canvas-control-tooltip-count')?.textContent).toBe('1 node');
      expect(tooltip.querySelector('.canvas-control-tooltip-row')?.lastElementChild?.textContent).toBe('failed');
      expect(tooltip.querySelector('.canvas-control-tooltip-context')?.textContent).toMatch(/^1 node\..*HTTP inventory failed\./);
      expect(toggle.getAttribute('aria-describedby')).toBe(tooltip.id);
    } finally {
      unbindHints();
      controller.dispose();
    }
  });

  it('removes its appended glyph on dispose so remount does not duplicate it', () => {
    const { root, toggle, graph } = setup();
    const first = createDiscoveryPanel(root, () => false);
    first.update(graph, batchWith([]));
    expect(toggle.querySelectorAll('[data-discovery-scan-count]')).toHaveLength(1);
    first.dispose();
    expect(toggle.querySelectorAll('[data-discovery-scan-count]')).toHaveLength(0);
    const second = createDiscoveryPanel(root, () => false);
    second.update(graph, batchWith([]));
    expect(toggle.querySelectorAll('[data-discovery-scan-count]')).toHaveLength(1);
    second.dispose();
  });
});

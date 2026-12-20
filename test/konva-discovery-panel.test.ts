import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyRemoteDiscovery, buildLocalGraph, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { createDiscoveryPanel } from '../src/experiments/konva-canvas/discovery-panel';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';
import { ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import { incompleteHistory } from '../src/experiments/konva-canvas/remembered-map-model';
import { bindCanvasHints } from '../src/experiments/konva-canvas/canvas-controls';

const inventory = { state: 'complete', coverage: 'HTTP advertisements only', local: 'known', rows: 3, discardedRows: 0, advertised: 3, omittedAdmissions: 0 } as const;
const emptyBatch = (): RemoteEnrichmentBatch<LocalGraph> => ({ discoveries: [], results: [], inventory, counts: {
  total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0
}, paused: false });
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
  root.append(toggle, panel);
  document.body.append(root);
  const graph = buildLocalGraph({ locals: [{ name: 'Local', readState: 'read', actions: [{ alias: 'remote', node: 'Unreachable', endpoint: 'action' }], events: [] }] });
  const failed = ownerFromName('Unreachable');
  return { root, toggle, panel, graph, failed };
}

afterEach(() => { document.body.replaceChildren(); });

describe('Konva discovery panel', () => {
  it('keeps the parent count, summarizes categories, and displays independent inventory caveats', () => {
    const { root, toggle, panel, graph, failed } = setup();
    const controller = createDiscoveryPanel(root, () => false);
    const batch: RemoteEnrichmentBatch<LocalGraph> = { ...batchWith([unsuccessful(failed)], { total: 2, pending: 1 }), inventory: { ...inventory, state: 'limited', local: 'limited', reason: 'rows', omittedAdmissions: 2 } };
    controller.update(graph, batch);

    expect(toggle.querySelector('[data-topology-short-summary]')?.textContent).toBe('4 discovered');
    expect(toggle.getAttribute('data-hint')).toContain('no advertised route 1');
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toContain('2 nodes');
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
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toContain('4 nodes');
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
    expect(panel.querySelector('[data-discovery-total]')?.textContent).toContain('0 nodes');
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

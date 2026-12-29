import { describe, expect, it, vi } from 'vitest';
import { buildLocalGraph, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import { countScan, DiscoverySummaryModel, scanIssue, scanOutcome, summarizeHealth, summarizeIssues, type ScanIssue } from '../src/experiments/konva-canvas/discovery-summary';
import { assignmentDiagnosticKey, type OwnerDiagnostics, type WiringSample } from '../src/experiments/konva-canvas/topology-diagnostics';
import type { RemoteEnrichmentBatch, RemoteEnrichmentResult } from '../src/experiments/konva-canvas/remote-enrichment';
import { ScanMembership } from '../src/experiments/konva-canvas/scan-membership';
import { createDiscoveryIssues } from '../src/experiments/konva-canvas/discovery-issues';
import '../src/components/nodel-collapse';

const result = (name: string, outcome: 'cutoff' | 'unsuccessful' | 'partial' | 'read', reason?: string) => ({
  owner: ownerFromName(name), lookupState: 'pending', issues: [], attempts: [],
  ...(outcome === 'cutoff' ? { outcome } : outcome === 'unsuccessful' ? { outcome, source: 'remote', reason } : { outcome, source: 'remote', prepared: {} })
}) as unknown as RemoteEnrichmentResult<never>;
const sample = (status: WiringSample['status'], alias: string): WiringSample => ({ kind: 'action', alias, targetKey: 'remote', endpoint: alias,
  state: status, status, reason: '', fault: status === 'fault', checkedAt: 1 });

const owner = (name: string, eligible: number, samples: WiringSample[], extra: Partial<OwnerDiagnostics> = {}): OwnerDiagnostics => ({ name, eligible, samples, ...extra });
const emptyScan = () => ({ admitted: 0, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 0 });
const health = { refreshEnabled: true, enabled: true, scanning: false, paused: false, available: true };

describe('typed discovery summary model', () => {
  it('keeps pending cutoff distinct from terminal failures and maps each failure once', () => {
    expect(scanOutcome(result('Cutoff', 'cutoff'))).toBe('pending');
    expect(scanOutcome(result('No route', 'unsuccessful', 'no-route'))).toBe('noRoute');
    expect(scanOutcome(result('Transport', 'unsuccessful', 'transport'))).toBe('unreachable');
    expect(scanOutcome(result('Lookup', 'unsuccessful', 'lookup-interrupted'))).toBe('pending');
    expect(scanIssue(result('Lookup interrupted', 'unsuccessful', 'lookup-interrupted'), { failed: 'Failed' })).toBeUndefined();
    expect(scanOutcome(result('Partial', 'partial'))).toBe('partial');
    expect(scanIssue(result('Cutoff', 'cutoff'), { cutoff: 'Deferred', failed: 'Failed' })).toBeUndefined();
  });

  it('uses the same lookup-failure owner IDs as the startup buckets and the accepted rolling ledger', () => {
    const results = [result('Broken lookup', 'unsuccessful', 'lookup-invalid-data'), result('Limited lookup', 'unsuccessful', 'lookup-limited'),
      result('Broken configuration', 'unsuccessful', 'invalid-data'), result('Interrupted lookup', 'unsuccessful', 'lookup-interrupted')];
    const [broken, limited, invalid, interrupted] = results.map(row => row.owner.key);
    const labels = { invalid: 'Invalid data', 'lookup-failed': 'Lookup failed' };
    const batch: RemoteEnrichmentBatch<LocalGraph> = { inventory: { state: 'complete', coverage: 'HTTP advertisements only', local: 'known', rows: 4, advertised: 4, discardedRows: 0, omittedAdmissions: 0 },
      counts: { total: 4, pending: 0, read: 0, partial: 0, unsuccessful: 4, noRoute: 0, unreachable: 0, invalid: 1, unresolved: 0, lookupFailed: 3 },
      discoveries: results.map(row => ({ owner: row.owner, lookupState: 'failed' })), results, paused: false };
    const graph = buildLocalGraph({ locals: [] });
    const ledger = new ScanMembership();
    ledger.accept(batch);
    const startupOutcomes = new Map(results.map(row => [row.owner.key, scanOutcome(row)]));
    for (const [membership, outcomes] of [[undefined, startupOutcomes], [ledger.members, ledger.presentationOutcomes]] as const) {
      const counts = countScan({ graph, membership, outcomes, localResultKeys: new Set(), batch: batch.counts, interruptedLookups: 1 });
      expect(counts).toMatchObject({ lookupFailed: 2, invalid: 1, pending: 1 });
      expect([...outcomes].filter(([, value]) => value === 'lookupFailed').map(([key]) => key)).toEqual(expect.arrayContaining([broken, limited]));
      expect([...outcomes].filter(([, value]) => value === 'lookupFailed')).toHaveLength(counts.lookupFailed);
      expect(outcomes.get(invalid!)).toBe('invalid');
      expect(outcomes.get(interrupted!)).toBe('pending');
    }
    expect(results.map(row => scanIssue(row, labels)?.reason)).toEqual(['Lookup failed', 'Lookup failed', 'Invalid data', undefined]);
  });

  it('uses accepted scan membership instead of map history and replaces outcomes on membership handoff', () => {
    const graph = buildLocalGraph({ locals: ['A', 'B', 'Retired'].map(name => ({ name, readState: 'read' as const })) });
    const batch = { total: 4, pending: 1, read: 1, partial: 0, unsuccessful: 2, unreachable: 1, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 1 };
    const membership = new Set([ownerFromName('A').key, ownerFromName('B').key]);
    const counts = countScan({ graph, membership, localMembers: membership, outcomes: new Map([[ownerFromName('A').key, 'read'], [ownerFromName('B').key, 'noRoute']]), localResultKeys: new Set(), batch });
    expect(counts).toMatchObject({ admitted: 2, local: 2, read: 1, noRoute: 1, pending: 0 });
    const startup = countScan({ graph, outcomes: new Map([[ownerFromName('Retired').key, 'unreachable']]), localResultKeys: new Set(), batch });
    const rolling = countScan({ graph, membership, outcomes: new Map([[ownerFromName('B').key, 'partial']]), localResultKeys: new Set(), batch });
    expect(startup.unreachable).toBe(1);
    expect(rolling).toMatchObject({ admitted: 2, partial: 1, unreachable: 0, noRoute: 0 });
    const stale = countScan({ graph, membership: new Set([ownerFromName('Only pending').key]), outcomes: new Map([[ownerFromName('Retired').key, 'read']]), localResultKeys: new Set(), batch });
    expect(stale).toMatchObject({ admitted: 1, read: 0, pending: 1 });
  });

  it('derives exact assignment health and does not convert unconfirmed samples into faults', () => {
    const diagnostics = [owner('Caller', 10, [sample('wired', 'a'), sample('wired', 'b'), sample('wired', 'c'), sample('wired', 'd'),
      sample('fault', 'e'), sample('fault', 'f'), sample('transitional', 'g')])];
    const base = { refreshEnabled: true, paused: false };
    expect(summarizeHealth(diagnostics, { ...base, enabled: true, scanning: false, available: true })).toEqual({ mode: 'available', eligible: 10, wired: 4, faults: 2, unconfirmed: 4 });
    expect(summarizeHealth([owner('Caller', 0, [])], { ...base, enabled: false, scanning: false, available: true }).mode).toBe('health-disabled');
    expect(summarizeHealth([], { ...base, enabled: true, scanning: true, available: false }).mode).toBe('loading');
    expect(summarizeHealth([], { ...base, enabled: true, scanning: false, available: true }).mode).toBe('no-eligible-bindings');
    expect(summarizeHealth([], { ...base, refreshEnabled: false, enabled: false, scanning: false, available: true }).mode).toBe('refresh-disabled');
    expect(summarizeHealth(diagnostics, { ...base, enabled: true, scanning: false, available: true, paused: true }).mode).toBe('paused');
  });

  it('groups issue ownership by exact key, preserves outside-membership presence, and counts faults separately', () => {
    const samples = [sample('fault', 'one'), sample('fault', 'two'), sample('fault', 'three')];
    const owners = new Map([
      ['owner:one', owner('Twin', 3, samples, { presence: 'lost' })],
      ['owner:two', owner('Twin', 0, [], { presence: 'unresolved' })],
      ['healthy', owner('Healthy', 1, [sample('wired', 'fine')])]
    ]);
    const issues = summarizeIssues([{ key: 'owner:one', name: 'Twin', reason: 'failed' }], owners);
    expect(issues).toEqual([
      { key: 'owner:one', name: 'Twin', discovery: true, faults: 3 },
      { key: 'owner:two', name: 'Twin', discovery: true, faults: 0 }
    ]);
  });

  it('publishes filtered current issues incrementally and removes disappeared changed owners', () => {
    const member = 'owner:current';
    const outside = 'owner:lost';
    const owners = new Map<string, OwnerDiagnostics>([
      [member, owner('Current', 1, [sample('fault', 'one')])],
      [outside, owner('Lost outside scan', 1, [sample('fault', 'old')], { presence: 'lost' })]
    ]);
    const membership = new Set([member]);
    const model = new DiscoverySummaryModel();
    const base = { scan: { admitted: 1, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 1 },
      membership, owners, scanIssues: [{ key: outside, name: 'Lost outside scan', reason: 'old scan failure' }],
      health: { refreshEnabled: true, enabled: true, scanning: false, paused: false, available: true } };
    const first = model.update(base);
    expect(first.issues).toEqual([
      { key: member, name: 'Current', discovery: false, faults: 1 },
      { key: outside, name: 'Lost outside scan', discovery: true, faults: 0 }
    ]);
    expect(first.health.faults).toBe(1);
    owners.delete(member);
    const second = model.update({ ...base, changedKeys: new Set([member]), scanIssues: [] });
    expect(second.issues).toEqual([{ key: outside, name: 'Lost outside scan', discovery: true, faults: 0 }]);
    expect(second.health).toMatchObject({ eligible: 0, faults: 0, unconfirmed: 0 });
  });

  it('keeps the issue snapshot and skips merging scan rows for equivalent diagnostic updates', () => {
    const fault = sample('fault', 'Run');
    const owners = new Map([['faulty', owner('Faulty', 2, [fault, sample('wired', 'Ready')], { presence: 'lost' })],
      ['other', owner('Other', 1, [sample('fault', 'Start')])]]);
    const read = vi.spyOn(owners, 'get');
    const scanRow: ScanIssue = { key: 'scan', name: 'Scan', reason: 'No route' };
    const enumerateScan = vi.fn(() => [scanRow][Symbol.iterator]());
    const model = new DiscoverySummaryModel();
    const base = { scan: emptyScan(), owners, health, scanIssues: { [Symbol.iterator]: enumerateScan } };
    const initial = model.update(base);
    const change = { ...base, changedKeys: new Set(['faulty']), scanChanged: false };
    enumerateScan.mockClear();
    owners.set('faulty', owner('Faulty', 2, [{ ...fault, checkedAt: 20 }, { ...sample('wired', 'Ready'), checkedAt: 20 }], { presence: 'lost', lastAttempt: 20 }));
    const equivalent = model.update(change);
    expect(equivalent.issues).toBe(initial.issues);
    expect(equivalent.health).toEqual(initial.health);
    expect(read).toHaveBeenCalledExactlyOnceWith('faulty');
    expect(enumerateScan).not.toHaveBeenCalled();

    // The contribution can change without altering any issue owner row.
    owners.set('faulty', owner('Faulty', 3, [fault, sample('transitional', 'Ready'), sample('transitional', 'Later')], { presence: 'missing' }));
    const coverageChanged = model.update(change);
    expect(coverageChanged.issues).toBe(initial.issues);
    expect(coverageChanged.health).toMatchObject({ eligible: 4, wired: 0, faults: 2, unconfirmed: 2 });
    expect(coverageChanged.coverage).toEqual({ checked: 4, lost: 0 });
    expect(enumerateScan).not.toHaveBeenCalled();

    const replay = model.update({ ...base, scanIssues: [{ ...scanRow }], changedKeys: new Set() });
    expect(replay.issues).toBe(initial.issues);
    owners.delete('faulty');
    const removed = model.update(change);
    expect(removed.issues.map(row => row.key)).toEqual(['other', 'scan']);
    expect(removed.health).toMatchObject({ eligible: 1, wired: 0, faults: 1, unconfirmed: 0 });
    expect(removed.coverage).toEqual({ checked: 1, lost: 0 });
    expect(initial.issues.map(row => row.key)).toEqual(['faulty', 'other', 'scan']);
    expect(initial.health).toMatchObject({ eligible: 3, wired: 1, faults: 2, unconfirmed: 0 });
  });

  it('updates the visible reason and exact fault control when changedKeys keeps the same owner snapshot', () => {
    const key = 'owner';
    const oldFault = { ...sample('fault', 'Run'), reason: 'Former reason' };
    const owners = new Map([[key, owner('Owner', 1, [oldFault], { presence: 'missing' })]]);
    const model = new DiscoverySummaryModel();
    const base = { scan: emptyScan(), owners, health, scanIssues: [] };
    const initial = model.update(base);
    const panel = document.createElement('section');
    const inspect = vi.fn();
    const view = createDiscoveryIssues(panel, 'summary-test', { hideHints: vi.fn(), fallbackFocus: () => panel,
      owner: id => owners.get(id), outcome: () => undefined, result: () => undefined, locate: vi.fn(), inspect });
    panel.append(view.section, view.pager);
    document.body.append(panel);
    const filter = { filter: 'all' } as const;
    function dispatch(control: Element) {
      view.click(new Event('click', { cancelable: true }), control, () => view.render(initial, filter, ''));
    }
    try {
      view.render(initial, filter, '');
      dispatch(panel.querySelector('summary')!);
      const oldButton = panel.querySelector('[data-inspect-owner]')!;
      expect(oldButton.textContent).toContain('Former reason');

      const replacement = { ...oldFault, endpoint: 'Replacement', reason: 'Current reason', checkedAt: 30 };
      owners.set(key, owner('Owner', 1, [replacement], { presence: 'lost' }));
      const changedKeys = new Set([key]);
      const next = model.update({ ...base, changedKeys, scanChanged: false });
      expect(next.issues).toBe(initial.issues);
      view.render(next, filter, '', true, changedKeys);
      expect(panel.querySelector('[data-issue-reason]')?.textContent).toBe('No longer discovered');
      expect(oldButton.isConnected).toBe(false);
      const currentButton = panel.querySelector('[data-inspect-owner]')!;
      expect(currentButton.textContent).toContain('Current reason');
      dispatch(oldButton);
      dispatch(currentButton);
      expect(inspect).toHaveBeenCalledExactlyOnceWith(key, assignmentDiagnosticKey(replacement));
    } finally { panel.remove(); }
  });
});

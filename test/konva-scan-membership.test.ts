import { describe, expect, it } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { declaredBindings } from '../src/experiments/konva-canvas/declared-bindings';
import { maxEnrichmentOwners, ownerFromName, type RemoteInventory } from '../src/experiments/konva-canvas/enrichment-transport';
import { localNodeKey, prepareRemoteOwnerInspection, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import type { LocalSnapshot } from '../src/experiments/konva-canvas/local-snapshot';
import { RememberedScanEvidence, RememberedStartupRemoval } from '../src/experiments/konva-canvas/remembered-map-evidence';
import type { RemoteEnrichmentBatch, RemoteEnrichmentResult } from '../src/experiments/konva-canvas/remote-enrichment';
import { ScanMembership } from '../src/experiments/konva-canvas/scan-membership';

type Result = RemoteEnrichmentResult<LocalGraph>;
const key = localNodeKey;
const localRow = (name: string, localPathName: string | null = name): LocalSnapshot['owners'][number] => ({
  name, key: key(name).startsWith('simple:') ? key(name).slice(7) : null, localPathName, status: 'unread', reason: 'unfinished'
});
const local = (names: string[], state: 'complete' | 'limited' = 'complete'): LocalSnapshot => ({
  owners: names.map(name => localRow(name)), inventory: { state, discardedRows: state === 'limited' ? 1 : 0 }
});
const inventory = (names: string[], limited?: RemoteInventory['limited']): RemoteInventory => ({
  advertisements: names.map(name => ({ owner: ownerFromName(name), routes: [], issues: [], advertised: true })),
  rows: names.length, discardedRows: 0, ...(limited ? { limited } : {})
});
const read = (name: string, source: 'local' | 'remote', bindings: NodelRemoteBindings = {}): Extract<Result, { outcome: 'read' | 'partial' }> => {
  const owner = ownerFromName(name);
  return { owner, source, lookupState: 'found', issues: [], attempts: [], ...prepareRemoteOwnerInspection(owner, bindings) };
};
const action = (node: string) => ({ node, action: 'Run' });
const failedRead = (name: string, reason: Extract<Result, { outcome: 'unsuccessful' }>['reason'], source: 'local' | 'remote' = 'remote'): Result => ({
  owner: ownerFromName(name), outcome: 'unsuccessful', source, lookupState: 'pending', issues: [], attempts: [], reason
});
const names = (scan: ScanMembership) => [...scan.members.values()].map(({ name }) => name).sort();

describe('ScanMembership', () => {
  it('uses startup deltas and the current outcomes rather than scheduler count totals', () => {
    const scan = new ScanMembership();
    const batch: RemoteEnrichmentBatch<LocalGraph> = {
      localSnapshot: local(['Local']), discoveries: [{ owner: ownerFromName('Peer'), lookupState: 'found', hostEvidence: 'peer.test' }],
      results: [failedRead('Peer', 'timeout'), read('Local', 'local', { actions: { Link: action('Target') } })],
      inventory: { ...scan.inventory, state: 'complete', rows: 1, advertised: 1 },
      counts: { ...scan.counts, pending: 900, unsuccessful: 200 }, paused: false
    };
    scan.accept(batch);
    expect(names(scan)).toEqual(['Local', 'Peer', 'Target']);
    expect(scan.advertised.get(key('Peer'))?.hostEvidence).toBe('peer.test');
    expect(scan.counts).toMatchObject({ total: 3, pending: 1, read: 1, unsuccessful: 1, unreachable: 1 });
    expect(scan.presentationOutcomes).toEqual(new Map([
      [key('Local'), 'read'], [key('Peer'), 'unreachable'], [key('Target'), 'pending']
    ]));
    const view = scan.members;
    const issues = scan.issues;
    const { localSnapshot: _localSnapshot, ...status } = batch;
    scan.accept({ ...status, discoveries: [], results: [], finish: 'complete' });
    expect(scan.members).toBe(view);
    expect(scan.issues).toBe(issues);
    scan.observations([failedRead('Peer', 'timeout'), failedRead('Peer', 'no-route')]);
    expect(scan.counts).toMatchObject({ unsuccessful: 1, unreachable: 0, noRoute: 1 });
    scan.observations([read('Peer', 'remote')]);
    expect(scan.counts).toMatchObject({ read: 2, unsuccessful: 0, noRoute: 0 });
    expect(scan.issues).toEqual([]);
    expect(scan.members).toBe(view);
  });

  it('projects cutoff and interrupted work as pending without changing ledger failure buckets', () => {
    const scan = new ScanMembership();
    scan.local(local(['Cutoff', 'Interrupted']));
    scan.observations([
      { owner: ownerFromName('Cutoff'), outcome: 'cutoff', lookupState: 'pending', issues: [], attempts: [] },
      failedRead('Interrupted', 'lookup-interrupted', 'local')
    ]);
    expect(scan.counts).toMatchObject({ total: 2, pending: 0, unsuccessful: 2, lookupFailed: 1 });
    expect(scan.presentationOutcomes).toEqual(new Map([[key('Cutoff'), 'pending'], [key('Interrupted'), 'pending']]));
  });

  it('follows both directions of configured references, rejects saved-only roots, and cuts off detached cycles', () => {
    const scan = new ScanMembership();
    scan.local(local(['Local']));
    scan.http(inventory(['Isolated']));
    scan.observations([
      read('Cycle 2', 'remote', { actions: { Back: action('Cycle 1') } }),
      read('Saved only', 'remote', { actions: { Unreachable: action('Ghost') } }),
      read('Cycle 1', 'remote', { events: { Subscribe: { node: 'Cycle 2', event: 'Changed' } } }),
      read('Local', 'local', { actions: { Forward: action('Cycle 1') } })
    ]);
    expect(names(scan)).toEqual(['Cycle 1', 'Cycle 2', 'Isolated', 'Local']);
    expect(scan.counts).toMatchObject({ read: 3, total: 4 });
    scan.observations([read('Local', 'local')]);
    expect(names(scan)).toEqual(['Isolated', 'Local']);
    expect(scan.counts).toMatchObject({ read: 1, total: 2 });
    scan.http(inventory(['Cycle 1']));
    expect(names(scan)).toEqual(['Cycle 1', 'Local']);
    expect(scan.counts.pending).toBe(1);
  });

  it('preserves omitted assignments on incomplete evidence but applies a positively observed retarget', () => {
    const scan = new ScanMembership();
    scan.local(local(['Root']));
    scan.observations([read('Root', 'local', { actions: { Kept: action('Old'), Gone: action('Held') } })]);
    scan.observations([failedRead('Root', 'transport', 'local')]);
    expect(names(scan)).toEqual(['Held', 'Old', 'Root']);
    const partial = { ...read('Root', 'local', { actions: { Kept: action('New') } }), outcome: 'partial' } as const;
    scan.observations([partial]);
    expect(names(scan)).toEqual(['Held', 'New', 'Root']);
    const issue = scan.issues[0];
    expect(issue?.outcome).toBe('partial');
    if (issue?.outcome !== 'partial') throw new Error('Expected a projected partial issue');
    expect(issue.prepared).not.toBe(partial.prepared);
    expect(issue.prepared.nodes.size).toBe(0);
    expect(scan.counts).toMatchObject({ partial: 1, unreachable: 0 });
    scan.observations([read('Root', 'local', { actions: { Kept: {}, Gone: {} } })]);
    expect(names(scan)).toEqual(['Root']);
    expect(scan.issues).toEqual([]);
  });

  it.each(['rolling', 'replacement', 'withheld replacement', 'later rolling'] as const)('cuts only schema-excluded reference paths in %s evidence', mode => {
    const original = new ScanMembership();
    original.local(local(['Root']));
    original.http(inventory(['Advertised']));
    original.observations([
      read('Root', 'local', { actions: { Kept: action('Unknown'), Sibling: action('Shared'), Gone: action('Detached'),
        AlsoGone: action('Shared'), LocalAd: action('Advertised'), Dispute: action('Disputed'), DISPUTE: action('Other') },
      events: { Kept: { node: 'Event Only', event: 'Changed' } } }),
      read('Detached', 'remote', { actions: { Child: action('Descendant') } })
    ]);
    const actionDefinition = { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } };
    const partial = read('Root', 'local', declaredBindings({ actions: { Kept: { node: '---', action: 'Run' }, Gone: action('Detached') }, events: {} },
      { type: 'object', properties: { actions: { type: 'object', properties: { 'K-ept': actionDefinition, Sibling: actionDefinition } } } }));
    expect(partial.outcome).toBe('partial');
    const scan = mode === 'rolling' ? original : new ScanMembership();
    if (mode !== 'rolling') {
      scan.local(local(['Root']));
      scan.http(inventory(['Advertised']));
      if (mode !== 'later rolling') {
        scan.observations([partial]);
        scan.stageRemovalExclusions(original, partial);
      }
      scan.inheritRemoval(original, new Set(mode === 'withheld replacement' ? [key('Root')] : []));
    }
    if (mode === 'withheld replacement') {
      expect(scan.removalMembers).toEqual(original.removalMembers);
      expect(names(scan)).toEqual(['Advertised', 'Root']);
      return;
    }
    if (mode !== 'replacement') {
      expect(scan.changesReferences({ ...partial, issues: ['identity-conflict'] })).toBe(false);
      expect(scan.changesReferences(partial)).toBe(true);
      scan.observations([partial]);
    }
    expect(scan.removalMembers).toEqual(new Set(['Root', 'Advertised', 'Shared', 'Unknown'].map(key)));
    expect(names(scan)).toEqual(mode === 'rolling' ? ['Advertised', 'Root', 'Shared', 'Unknown'] : ['Advertised', 'Root']);
    expect(scan.changesReferences(partial)).toBe(false);
    expect(scan.counts.partial).toBe(1);
  });

  it('preserves known local and HTTP membership on incomplete or failed inventories', () => {
    const scan = new ScanMembership();
    scan.local(local(['Local']));
    scan.http(inventory(['Remote']));
    scan.observations([read('Local', 'local', { actions: { Link: action('Target') } })]);
    scan.local(local(['New local'], 'limited'));
    scan.http(inventory(['New remote'], 'malformed-rows'));
    expect(names(scan)).toEqual(['Local', 'New local', 'New remote', 'Remote', 'Target']);
    expect(scan.inventory).toMatchObject({ local: 'limited', state: 'limited', reason: 'malformed-rows', advertised: 1 });
    expect(scan.localMembers).toEqual(new Map([[key('Local'), 'Local'], [key('New local'), 'New local']]));
    expect(scan.locals.has(key('Local'))).toBe(false);
    scan.failed('local');
    scan.failed('http');
    expect(scan.inventory).toMatchObject({ local: 'unknown', state: 'failed' });
    expect(names(scan)).toEqual(['Local', 'New local', 'New remote', 'Remote', 'Target']);
    scan.local(local(['Local']));
    scan.http(inventory(['New remote']));
    expect(names(scan)).toEqual(['Local', 'New remote', 'Target']);
    expect(scan.localMembers).toEqual(new Map([[key('Local'), 'Local']]));
    expect(scan.locals.get(key('Local'))).toBe('Local');
    expect(scan.inventory).toMatchObject({ local: 'known', state: 'complete', advertised: 1 });
    expect(scan.inventory.reason).toBeUndefined();
    scan.local(local([]));
    scan.http(inventory([]));
    expect(scan.counts.total).toBe(0);
  });

  it('validates membership keys and prevents local/remote source confusion', () => {
    const scan = new ScanMembership();
    scan.local({ owners: [localRow('Local'), localRow('LOCAL'), localRow('Pathless', null), localRow('---'), localRow('Unique'),
      { ...localRow('Invalid'), key: 'other' }], inventory: { state: 'complete', discardedRows: 0 } });
    const advertised = inventory(['Local', 'Peer']);
    scan.http({ ...advertised, advertisements: [...advertised.advertisements, {
      owner: { ...ownerFromName('Fake'), id: 'invalid' }, routes: [], issues: [], advertised: true
    }] });
    scan.observations([read('Local', 'remote', { actions: { WrongSource: action('Ghost') } }),
      read('LOCAL', 'local', { actions: { Ambiguous: action('Ghost') } })]);
    expect(scan.localMembers).toEqual(new Map([
      [key('Local'), 'LOCAL'], [key('Pathless'), 'Pathless'], [key('---'), '---'], [key('Unique'), 'Unique']
    ]));
    expect(scan.locals).toEqual(new Map([[key('Unique'), 'Unique']]));
    expect(names(scan)).toEqual(['---', 'LOCAL', 'Pathless', 'Peer', 'Unique']);
    expect(scan.inventory).toMatchObject({ local: 'limited', state: 'limited', reason: 'malformed-rows' });
    expect(scan.counts.read).toBe(0);
    scan.reset();
    expect(scan.counts).toMatchObject({ total: 0, pending: 0, read: 0 });
    expect(scan.inventory).toMatchObject({ state: 'pending', local: 'unknown' });
    expect(scan.localMembers.size + scan.locals.size + scan.advertised.size + scan.issues.length).toBe(0);
  });

  it('keeps positive membership when a complete inventory reports an ambiguous address', () => {
    const scan = new ScanMembership();
    scan.local(local(['Local']));
    const before = scan.locals;
    scan.local({ owners: [{ ...localRow('LOCAL', null), status: 'unread', reason: 'ambiguous' }], inventory: { state: 'complete', discardedRows: 0 } });

    expect(scan.inventory.local).toBe('known');
    expect(scan.localMembers.get(key('Local'))).toBe('LOCAL');
    expect(scan.locals.has(key('Local'))).toBe(false);
    expect(before.get(key('Local'))).toBe('Local');
  });

  it('protects targets from a coalesced local read without granting a path or admitting children', () => {
    const scan = new ScanMembership();
    // Panel (East) and Panel (West) have one proven URL but no unique link spelling.
    const panel = 'Panel (East)';
    scan.local({ owners: [localRow(panel, null)], inventory: { state: 'complete', discardedRows: 0 } });
    scan.observations([read(panel, 'remote', { actions: { WrongSource: action('Ghost') } }),
      read('Panel (West)', 'local', { actions: { WrongSpelling: action('Ghost') } })]);
    expect(scan.protectsRemoval(key('Ghost'))).toBe(false);
    const conflict = read(panel, 'local', { actions: { Link: action('Old Peer'), LINK: action('Other'), Good: action('Direct') } });
    expect(conflict.prepared.connections.size).toBe(1);
    scan.observations([conflict, read('Direct', 'remote', { actions: { Link: action('Detached') } })]);
    expect(scan.locals.size).toBe(0);
    expect(names(scan)).toEqual([panel]);
    expect(scan.counts).toMatchObject({ read: 0, partial: 0 });
    expect(scan.removalMembers).toEqual(new Set([panel, 'Old Peer', 'Other', 'Direct'].map(key)));
    expect(scan.removalOverflow).toBe(false);
    scan.observations([failedRead(panel, 'transport', 'local')]);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    scan.local(local([]));
    expect(scan.removalMembers.size).toBe(0);
  });

  it('does not admit disputed targets or inspect their children, but protects their named identities', () => {
    const scan = new ScanMembership();
    scan.local(local(['Root']));
    scan.observations([read('Root', 'local', { actions: { Link: action('Before') } })]);
    const result = read('Root', 'local', { actions: { Link: action('History'), Good: action('After') } });
    const historical = [...result.prepared.connections.values()].find(row => row.alias === 'Link')!;
    historical.historical = true;
    scan.observations([result]);
    expect(names(scan)).toEqual(['After', 'Before', 'Root']);
    const conflict = read('Root', 'local', { actions: { Link: action('One'), LINK: action('Two') } });
    expect(conflict.prepared.connections.size).toBe(0);
    expect(scan.referencedKeys(conflict)).toEqual(new Set([key('One'), key('Two')]));
    expect(scan.changesReferences(conflict)).toBe(true);
    scan.observations([conflict, read('One', 'remote', { actions: { Link: action('Detached child') } })]);
    expect(names(scan)).toEqual(['After', 'Before', 'Root']);
    expect(scan.removalMembers).toEqual(new Set(['After', 'Before', 'Root', 'One', 'Two'].map(key)));
    expect(scan.counts.partial).toBe(1);
    expect(scan.changesReferences(conflict)).toBe(false);
    const changed = read('Root', 'local', { actions: { Link: action('One'), LINK: action('Three') } });
    expect(scan.changesReferences(changed)).toBe(true);
    expect(scan.referencedKeys(changed)).toEqual(new Set([key('One'), key('Three')]));
    scan.observations([changed]);
    expect(scan.removalMembers.has(key('Three'))).toBe(true);
    scan.observations([failedRead('Root', 'transport', 'local')]);
    expect(scan.removalMembers.has(key('Three'))).toBe(true);
    const complete = read('Root', 'local', { actions: { Link: action('One') } });
    expect(scan.changesReferences(complete)).toBe(true);
    scan.observations([complete]);
    expect(names(scan)).toEqual(['One', 'Root']);
    expect(scan.removalMembers).toEqual(new Set([key('One'), key('Root')]));
  });

  it.each(['action', 'event'] as const)('protects one logical target when conflicting %s aliases name different endpoints on that target', kind => {
    const scan = new ScanMembership();
    scan.local(local(['Root']));
    const conflict = read('Root', 'local', {
      [`${kind}s`]: { Link: { node: 'Old Peer', [kind]: 'Go' }, LINK: { node: 'OLD PEER', [kind]: 'Stop' } }
    });
    expect(scan.referencedKeys(conflict)).toEqual(new Set([key('Old Peer')]));
    scan.observations([conflict]);
    expect(scan.removalMembers.has(key('Old Peer'))).toBe(true);
    expect(scan.members.has(key('Old Peer'))).toBe(false);
  });

  it('bounds admissions and preserves existing roots when a limited inventory fills capacity', () => {
    const scan = new ScanMembership();
    scan.local(local(['Original']));
    const peers = Array.from({ length: maxEnrichmentOwners }, (_, index) => `Peer ${index}`);
    scan.http(inventory(peers));
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    expect(scan.inventory).toMatchObject({ state: 'limited', reason: 'capacity', omittedAdmissions: 1 });
    expect(scan.members.has(key(peers.at(-1)!))).toBe(false);
    expect(scan.removalMembers.has(key(peers.at(-1)!))).toBe(true);
    expect(scan.removalOverflow).toBe(false);
    scan.local(local(peers, 'limited'));
    expect(scan.members.get(key('Original'))?.name).toBe('Original');
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    scan.local(local([]));
    expect(scan.inventory).toMatchObject({ state: 'complete', omittedAdmissions: 0 });
    expect(scan.members.has(key('Original'))).toBe(false);
  });

  it('requires a complete local inventory after a limited union drops a positive local claim', () => {
    const scan = new ScanMembership();
    scan.local(local(Array.from({ length: maxEnrichmentOwners }, (_, i) => `Local ${i}`)));
    scan.local(local(['New local'], 'limited'));
    expect(scan.localMembers.size).toBe(maxEnrichmentOwners);
    expect(scan.removalOverflow).toBe(true);
    scan.local(local([], 'limited'));
    scan.http(inventory([]));
    expect(scan.removalOverflow).toBe(true);
    scan.local(local([]));
    expect(scan.removalOverflow).toBe(false);
  });

  it('does not treat a still-advertised owner leaving the worklist as withdrawal of its disputed targets', () => {
    const scan = new ScanMembership();
    scan.http(inventory(['Remote']));
    scan.observations([read('Remote', 'remote', { actions: { Link: action('Old Peer'), LINK: action('Other') } })]);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    expect(scan.removalOverflow).toBe(false);
    scan.local(local(Array.from({ length: maxEnrichmentOwners }, (_, i) => `Local ${i}`)));
    expect(scan.advertised.has(key('Remote'))).toBe(true);
    expect(scan.members.has(key('Remote'))).toBe(false);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    scan.reset();
    expect(scan.removalOverflow).toBe(false);
  });

  it('guards disputed targets first observed after local admissions displaced their HTTP owner', () => {
    const scan = new ScanMembership();
    scan.http(inventory(['Remote']));
    expect(scan.members.has(key('Remote'))).toBe(true);
    scan.local(local(Array.from({ length: maxEnrichmentOwners }, (_, i) => `Local ${i}`)));
    expect(scan.members.has(key('Remote'))).toBe(false);
    expect(scan.advertised.has(key('Remote'))).toBe(true);
    scan.observations([failedRead('Remote', 'transport'), read('Detached', 'remote', { actions: { Link: action('Ignored') } })]);
    scan.observations([read('Remote', 'remote')]);
    expect(scan.removalOverflow).toBe(false);
    const late = read('Remote', 'remote', { actions: { Link: action('Old Peer'), LINK: action('Other') } });
    expect(late.prepared.connections.size).toBe(0);
    scan.observations([late]);
    expect(scan.removalOverflow).toBe(true);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    expect(scan.members.has(key('Remote'))).toBe(false);
    const next = new ScanMembership();
    next.local(local([]));
    next.http(inventory(['Remote', 'Unrelated']));
    next.observations([failedRead('Remote', 'transport'), failedRead('Unrelated', 'transport')]);
    next.inheritRemoval(scan, new Set());
    scan.reset();
    expect(scan.removalOverflow).toBe(false);
    expect(next.removalOverflow).toBe(true);
    next.observations([{ ...read('Remote', 'remote'), outcome: 'partial' }]);
    expect(next.removalOverflow).toBe(true);
    const recovered = read('Remote', 'remote');
    expect(next.changesReferences(recovered)).toBe(true);
    next.observations([recovered]);
    expect(next.protectsRemoval(key('Old Peer'))).toBe(false);
    expect(next.counts.unsuccessful).toBe(1);
  });

  it('carries one removal-only path through repeated failed HTTP inventories and drops it on withdrawal', () => {
    let scan = new ScanMembership();
    scan.http(inventory(['Remote']));
    scan.observations([read('Remote', 'remote', { actions: { Link: action('Peer') } }),
      read('Peer', 'remote', { actions: { Back: action('Remote'), Link: action('Old'), LINK: action('Other') } })]);
    for (let i = 0; i < 5; i++) {
      const next = new ScanMembership();
      next.local(local([]));
      if (i % 2) next.http(inventory([], 'malformed-rows'));
      else next.failed('http');
      next.inheritRemoval(scan, new Set());
      scan.reset();
      scan = next;
      expect(scan.removalMembers).toEqual(new Set(['Remote', 'Peer', 'Old', 'Other'].map(key)));
      expect(scan.removalOverflow).toBe(false);
      expect(scan.advertised.size + scan.locals.size + scan.members.size + scan.issues.length).toBe(0);
    }
    scan.http(inventory([]));
    expect(scan.removalMembers.size).toBe(0);
  });

  it('merges named positives without accepting partial, shared or withheld reads as withdrawal', () => {
    let scan = new ScanMembership();
    scan.local(local(['Root']));
    scan.observations([read('Root', 'local', { actions: { Link: action('Old'), LINK: action('Other') } })]);
    for (const mode of ['partial', 'partial', 'shared', 'withheld']) {
      const next = new ScanMembership();
      next.local(mode === 'shared' ? { ...local([]), owners: [localRow('Root', null)] } : local(['Root']));
      next.observations([mode === 'partial' ? read('Root', 'local', { actions: { Link: action('New'), LINK: action('Other') } }) : read('Root', 'local')]);
      next.inheritRemoval(scan, new Set(mode === 'withheld' ? [key('Root')] : []));
      scan = next;
      expect(names(scan)).toEqual(['Root']);
      expect(scan.removalMembers).toEqual(new Set(['Root', 'Old', 'Other', 'New'].map(key)));
      expect(scan.protectsRemoval(key('Unrelated'))).toBe(false);
    }
    const empty = read('Root', 'local');
    expect(scan.changesReferences(empty)).toBe(true);
    scan.observations([empty]);
    expect(scan.removalMembers).toEqual(new Set([key('Root')]));
    expect(scan.changesReferences(empty)).toBe(false);
  });

  it('guards startup-only removal when one result exceeds the reference budget, including disputed targets', () => {
    const scan = new ScanMembership();
    const actions = Object.fromEntries(Array.from({ length: maxEnrichmentOwners }, (_, i) => [`Link ${i}`, action('Peer')]));
    const oversized = read('Root', 'local', { actions, events: {
      Watch: { node: 'Old Peer', event: 'Start' }, WATCH: { node: 'Other', event: 'Stop' }
    } });
    expect(oversized.prepared.connections.size).toBe(maxEnrichmentOwners);
    expect(scan.referencedKeys(oversized)).toBe('overflow');
    const startup = new RememberedStartupRemoval(new RememberedScanEvidence(), () => true);
    const batch = { inventory: { ...scan.inventory, state: 'complete' }, counts: scan.counts,
      localSnapshot: local(['Root']), discoveries: [], paused: false, finish: 'complete' } as const;
    startup.accept({ ...batch, results: [oversized] }, () => {});
    startup.publish(apply => apply());
    expect(startup.protected(key('Old Peer'))).toBe(true);
    expect(startup.decision(key('Old Peer'))).toBe('waiting');
    expect(startup.guard().check()).toBe(false);
    startup.invalidate();
    startup.accept({ ...batch, results: [failedRead('Root', 'transport', 'local')] }, () => {});
    startup.publish(apply => apply());
    expect(startup.decision(key('Old Peer'))).toBe('unconfirmed');
    expect(startup.guard().check()).toBe(true);
  });

  it('protects fresh positive HTTP identities rejected by a full rolling advertisement ledger', () => {
    const scan = new ScanMembership();
    const peers = Array.from({ length: maxEnrichmentOwners }, (_, index) => `Peer ${index}`);
    scan.http(inventory(peers));
    scan.http(inventory(['Old Peer'], 'malformed-rows'));
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    expect(scan.advertised.has(key('Old Peer'))).toBe(false);
    expect(scan.removalMembers.has(key('Old Peer'))).toBe(true);
    expect(scan.inventory).toMatchObject({ state: 'limited', reason: 'malformed-rows', omittedAdmissions: 1 });
    scan.failed('http');
    expect(scan.removalMembers.has(key('Old Peer'))).toBe(true);
    scan.http(inventory(['Another Peer'], 'malformed-rows'));
    expect(scan.removalMembers.has(key('Old Peer'))).toBe(true);
    expect(scan.removalMembers.has(key('Another Peer'))).toBe(true);
    expect(scan.removalOverflow).toBe(false);
    const latest = Array.from({ length: maxEnrichmentOwners }, (_, index) => `Latest ${index}`);
    scan.http(inventory(latest, 'malformed-rows'));
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    expect(scan.removalMembers.size).toBe(2 * maxEnrichmentOwners);
    expect(scan.removalMembers.has(key(latest.at(-1)!))).toBe(true);
    expect(scan.removalOverflow).toBe(true);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    scan.http(inventory([], 'malformed-rows'));
    scan.failed('http');
    scan.local(local([]));
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(true);
    scan.http(inventory([]));
    expect(scan.removalOverflow).toBe(false);
    expect(scan.protectsRemoval(key('Old Peer'))).toBe(false);
    expect(scan.removalMembers.size).toBe(0);
    expect(scan.members.size).toBe(0);
  });
});

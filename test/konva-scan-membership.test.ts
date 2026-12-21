import { describe, expect, it } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { maxEnrichmentOwners, ownerFromName, type RemoteInventory } from '../src/experiments/konva-canvas/enrichment-transport';
import { localNodeKey, prepareRemoteOwnerInspection, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import type { LocalSnapshot } from '../src/experiments/konva-canvas/local-snapshot';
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

  it('never expands bare prepared nodes, historical wires, or disputed aliases', () => {
    const scan = new ScanMembership();
    scan.local(local(['Root']));
    scan.observations([read('Root', 'local', { actions: { Link: action('Before') } })]);
    const result = read('Root', 'local', { actions: { Link: action('History'), Good: action('After') } });
    const historical = [...result.prepared.connections.values()].find(row => row.alias === 'Link')!;
    historical.historical = true;
    scan.observations([result]);
    expect(names(scan)).toEqual(['After', 'Before', 'Root']);
    scan.observations([read('Root', 'local', { actions: { Link: action('One'), LINK: action('Two') } })]);
    expect(names(scan)).toEqual(['After', 'Before', 'Root']);
    expect(scan.counts.partial).toBe(1);
  });

  it('bounds admissions and preserves existing roots when a limited inventory fills capacity', () => {
    const scan = new ScanMembership();
    scan.local(local(['Original']));
    const peers = Array.from({ length: maxEnrichmentOwners }, (_, index) => `Peer ${index}`);
    scan.http(inventory(peers));
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    expect(scan.inventory).toMatchObject({ state: 'limited', reason: 'capacity', omittedAdmissions: 1 });
    scan.local(local(peers, 'limited'));
    expect(scan.members.get(key('Original'))?.name).toBe('Original');
    expect(scan.members.size).toBe(maxEnrichmentOwners);
    scan.local(local([]));
    expect(scan.inventory).toMatchObject({ state: 'complete', omittedAdmissions: 0 });
    expect(scan.members.has(key('Original'))).toBe(false);
  });
});

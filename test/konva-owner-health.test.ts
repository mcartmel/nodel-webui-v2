import { describe, expect, it } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { localGraphBindingId, localGraphNodeId, localNodeKey, prepareRemoteOwnerInspection, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { OwnerHealth } from '../src/experiments/konva-canvas/owner-health';
import type { RemoteEnrichmentResult } from '../src/experiments/konva-canvas/remote-enrichment';

const now = 1_797_734_042_000;
const key = localNodeKey('Caller');
const peer = localNodeKey('Subscriber');
const owner = (name: string) => ({ name, key: localNodeKey(name), id: localGraphNodeId(localNodeKey(name)) });
const read = (name: string, bindings: NodelRemoteBindings) => {
  const identity = owner(name);
  return {
    owner: identity, source: 'remote', lookupState: 'found', issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(identity, bindings)
  } satisfies RemoteEnrichmentResult<LocalGraph>;
};
const action = (alias: string, node: string, endpoint: string, state: string, seq = 0) => ({
  [alias]: { name: alias, node, action: endpoint, bindingState: state, bindingStateSeqNum: seq }
});
const event = (alias: string, node: string, endpoint: string, state: string, seq = 0) => ({
  [alias]: { name: alias, node, eventPoint: endpoint, bindingState: state, statusSeq: seq }
});
const basic = () => read('Caller', { actions: { 'Main Link': { node: 'Target', action: 'Start' } } });

describe('OwnerHealth', () => {
  it('correlates canonical aliases with exact configured names, not shared graph labels', () => {
    const health = new OwnerHealth();
    const result = read('Caller', { actions: {
      A: { node: 'TARGET', action: 'START' }, 'Main Link': { node: 'Target', action: 'Start' }
    } });
    const connection = result.prepared.connections.get(localGraphBindingId(key, 'action', 'Main Link'))!;
    expect(result.prepared.ports.get(connection.toPortId)?.name).toBe('START');
    expect(result.prepared.nodes.get(localGraphNodeId(localNodeKey('Target')))?.name).toBe('TARGET');
    expect(health.configure(key, result)).toEqual(new Set(['action']));
    expect(health.diagnostics(key, now)).toEqual({ eligible: 2, samples: [] });
    expect(health.observe(key, 'action', action('main-link', 'TARGET', 'START', 'ResolutionFailure'), now)).toBe(false);
    expect(health.observe(key, 'action', action('main-link', 'Target', 'Start', 'Wired'), now)).toBe(true);
    expect(health.diagnostics(key, now)).toEqual({ eligible: 2, samples: [{
      kind: 'action', alias: 'Main Link', targetKey: localNodeKey('Target'), endpoint: 'Start',
      fault: false, state: 'Wired', status: 'wired', reason: 'Last reported wired', checkedAt: now
    }] });
  });

  it('isolates identical aliases by owner and kind and reads self-links from their owner', () => {
    const health = new OwnerHealth();
    expect(health.configure(key, read('Caller', {
      actions: { Link: { node: 'Subscriber', action: 'Start' } },
      events: { Link: { node: 'Caller', event: 'Ready' } }
    }))).toEqual(new Set(['action', 'event']));
    expect(health.configure(peer, read('Subscriber', {
      events: { Link: { node: 'Caller', event: 'Ready' } }
    }))).toEqual(new Set(['event']));
    expect(health.observe(key, 'event', event('Link', 'Caller', 'Ready', 'Wired'), now)).toBe(true);
    expect(health.observe(key, 'action', action('Link', 'Subscriber', 'Start', 'MissingActionPoint'), now)).toBe(true);
    expect(health.observe(peer, 'event', event('Link', 'Caller', 'Ready', 'MissingEventPoint'), now)).toBe(true);
    expect(health.observe(peer, 'action', action('Link', 'Subscriber', 'Start', 'Wired'), now)).toBe(false);
    expect(health.diagnostics(key, now).samples).toMatchObject([
      { kind: 'action', fault: true, status: 'fault', targetKey: peer }, { kind: 'event', fault: false, status: 'wired', targetKey: key }
    ]);
    expect(health.diagnostics(peer, now).samples).toMatchObject([{ kind: 'event', fault: true, targetKey: key }]);
    expect(health.observe(key, 'action', undefined, now + 1)).toBe(true);
    expect(health.observe(key, 'action', undefined, now + 2)).toBe(false);
    expect(health.diagnostics(key, now + 2)).toMatchObject({ eligible: 2, samples: [{ kind: 'event', state: 'Wired' }] });
  });

  it('keeps only affirmative exact assignments from partial config and declines conflicting or historical evidence', () => {
    const health = new OwnerHealth();
    const partial = read('Caller', { actions: {
      'Main Link': { node: 'Target', action: 'Start' }, Disputed: { node: 'Target', action: 'Start' },
      'DIS-PUTED': { node: 'Other', action: 'Start' }, Unset: {}, Incomplete: { node: 42 }
    } });
    expect(partial.outcome).toBe('partial');
    expect(health.configure(key, partial)).toEqual(new Set(['action']));
    expect(health.diagnostics(key, now).eligible).toBe(1);
    expect(health.observe(key, 'action', action('Disputed', 'Target', 'Start', 'ResolutionFailure'), now)).toBe(false);
    const conflicting = { ...partial, issues: ['identity-conflict'] } satisfies RemoteEnrichmentResult<LocalGraph>;
    expect(health.configure(key, conflicting).size).toBe(0);
    expect(health.configure(peer, basic()).size).toBe(0);
    const historical = basic();
    historical.prepared.connections.get(localGraphBindingId(key, 'action', 'Main Link'))!.historical = true;
    expect(health.configure(key, historical).size).toBe(0);
    const noExact = basic();
    const id = localGraphBindingId(key, 'action', 'Main Link');
    noExact.prepared.connections.set(id, { ...noExact.prepared.connections.get(id)! });
    expect(health.configure(key, noExact).size).toBe(0);
  });

  it('clears state on save, retarget, failure and unset without migrating a prior fault to a replacement wire', () => {
    const health = new OwnerHealth();
    const old = action('Main Link', 'Target', 'Start', 'ResolutionFailure', 10);
    const replacement = read('Caller', { actions: { 'Main Link': { node: 'Replacement', action: 'Stop' } } });
    health.configure(key, basic());
    health.observe(key, 'action', old, now);
    health.invalidate(key);
    expect(health.diagnostics(key, now + 1)).toEqual({ eligible: 0, samples: [] });
    expect(health.observe(key, 'action', old, now + 1)).toBe(false);
    health.configure(key, replacement);
    expect(health.observe(key, 'action', old, now + 2)).toBe(false);
    expect(health.observe(key, 'action', action('Main Link', 'Replacement', 'Stop', 'Wired'), now + 3)).toBe(true);
    expect(health.diagnostics(key, now + 3).samples).toMatchObject([{ state: 'Wired', endpoint: 'Stop' }]);
    expect(health.configure(key, {
      owner: owner('Caller'), source: 'remote', outcome: 'unsuccessful', reason: 'timeout', lookupState: 'found', issues: [], attempts: []
    }).size).toBe(0);
    expect(health.configure(key, read('Caller', { actions: { 'Main Link': {} } })).size).toBe(0);
    expect(health.diagnostics(key, now + 4)).toEqual({ eligible: 0, samples: [] });
  });

  it('uses runtime sequence for transitions and local observation time for grace and diagnostics', () => {
    const health = new OwnerHealth();
    health.configure(key, basic());
    const resolved = action('Main Link', 'Target', 'Start', 'Resolved', 1);
    expect(health.observe(key, 'action', resolved, now)).toBe(true);
    expect(health.diagnostics(key, now + 10_000).samples).toMatchObject([{ state: 'Resolved', status: 'transitional', fault: false, checkedAt: now }]);
    expect(health.observe(key, 'action', resolved, now)).toBe(false);
    expect(health.observe(key, 'action', resolved, now + 10_000)).toBe(true);
    expect(health.diagnostics(key, now + 10_000).samples).toMatchObject([{ state: 'Resolved', status: 'fault', fault: true, checkedAt: now + 10_000 }]);
    expect(health.observe(key, 'action', action('Main Link', 'Target', 'Start', 'Wired', 2), now + 11_000)).toBe(true);
    expect(health.diagnostics(key, now + 11_000).samples).toMatchObject([{ state: 'Wired', status: 'wired', fault: false }]);
    expect(health.observe(key, 'action', action('Main Link', 'Target', 'Start', 'Empty', 0), now + 12_000)).toBe(true);
    expect(health.diagnostics(key, now + 12_000)).toEqual({ eligible: 1, samples: [] });
  });

  it('expires each owner once at the supplied cadence without reviving samples or losing watermark', () => {
    let maxAgeMs = 13_000;
    const health = new OwnerHealth(() => maxAgeMs);
    const resolved = action('Main Link', 'Target', 'Start', 'Resolved', 2);
    health.configure(key, basic());
    health.observe(key, 'action', resolved, now);
    expect(health.expire(now + maxAgeMs)).toEqual(new Set());
    expect(health.diagnostics(key, now + maxAgeMs + 1)).toEqual({ eligible: 1, samples: [] });
    expect(health.expire(now + maxAgeMs + 1)).toEqual(new Set([key]));
    expect(health.expire(now + maxAgeMs + 2)).toEqual(new Set());
    maxAgeMs *= 2;
    expect(health.diagnostics(key, now + 14_000).samples).toEqual([]);
    expect(health.observe(key, 'action', resolved, now + 14_000)).toBe(true);
    expect(health.diagnostics(key, now + 14_000).samples).toMatchObject([{ fault: false }]);
    expect(health.observe(key, 'action', undefined, now + 13_000)).toBe(false);
    expect(health.observe(key, 'action', action('Main Link', 'Target', 'Start', 'Wired', 1), now + 15_000)).toBe(true);
    expect(health.diagnostics(key, now + 15_000).samples).toEqual([]);
  });
});

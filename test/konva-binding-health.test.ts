import { describe, expect, it } from 'vitest';
import fixture from './fixtures/java-binding-health.json';
import {
  bindingHealthAt, classifyBindingHealthState, decodeBindingHealth, reduceBindingHealth,
  type BindingHealthRequest, type BindingHealthSample, type BindingHealthScope
} from '../src/experiments/konva-canvas/binding-health';
import { localNodeKey } from '../src/experiments/konva-canvas/local-graph';

const actionRow = { name: 'Link', node: 'Fixture Target', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 0 };
const eventRow = { name: 'Link', node: 'Fixture Target', eventPoint: 'Ready', event: 'Ready', bindingState: 'Wired', status: 'Wired', statusSeq: 0 };
const timestamp = '2025-01-01T00:00:00.000Z';

describe('decodeBindingHealth', () => {
  it('decodes the bytes emitted by pinned Java for both kinds, including seq zero and exact names', () => {
    const self = localNodeKey('self-link');
    const main = localNodeKey('main link');
    const actions = decodeBindingHealth(JSON.parse(fixture.remoteActions.body), 'action');
    const events = decodeBindingHealth(JSON.parse(fixture.remoteEvents.body), 'event');
    expect(new TextEncoder().encode(fixture.remoteActions.body)).toHaveLength(fixture.remoteActions.bytes);
    expect(new TextEncoder().encode(fixture.remoteEvents.body)).toHaveLength(fixture.remoteEvents.bytes);
    expect(actions).toEqual(new Map([
      [main, { node: 'Café (Room 2)', endpoint: 'Start Playback', state: 'Empty', seq: 0 }],
      [self, { node: 'Fixture Owner', endpoint: 'Restart Show', state: 'ResolutionFailure', seq: 1797734054200, timestamp }]
    ]));
    expect(events).toEqual(new Map([
      [main, { node: 'Café (Room 2)', endpoint: 'Playback Ended', state: 'Empty', seq: 0 }],
      [self, { node: 'Fixture Owner', endpoint: 'Show Ready', state: 'Wired', seq: 1797734054201, timestamp }]
    ]));
  });

  it('does not infer health from activity, assignments, argument data or the other collection', () => {
    expect(decodeBindingHealth([{ alias: 'Link', seq: 0, source: 'remote', type: 'actionBinding', arg: 'Wired' }], 'action').size).toBe(0);
    expect(decodeBindingHealth({ Link: { name: 'Link', node: 'Target', action: 'Start', arg: 'Wired' } }, 'action').size).toBe(0);
    expect(decodeBindingHealth({ Link: actionRow }, 'event').size).toBe(0);
    expect(decodeBindingHealth({ Link: eventRow }, 'action').size).toBe(0);
    expect(decodeBindingHealth({ Link: { ...actionRow, argSeqNum: 991, argTimestamp: timestamp, arg: 'discard me' } }, 'action')
      .get(localNodeKey('Link'))).toEqual({ node: 'Fixture Target', endpoint: 'Start', state: 'Wired', seq: 0 });
    expect(decodeBindingHealth({ Link: { ...eventRow, statusSeq: undefined, argSeq: 123, argTimestamp: timestamp } }, 'event')
      .get(localNodeKey('Link'))).toEqual({ node: 'Fixture Target', endpoint: 'Ready', state: 'Wired' });
  });

  it('rejects malformed identities, contradictions, ambiguous aliases and closed/unset clients', () => {
    for (const row of [null, [], { ...actionRow, name: 'Different' }, { ...actionRow, node: '(comment)' }, { ...actionRow, node: '\ud800' },
      { ...actionRow, action: '   ' }, { ...actionRow, closed: true }, { ...actionRow, isUnbound: true },
      { ...actionRow, bindingState: false }, { ...actionRow, bindingStateSeqNum: -1 },
      { ...actionRow, bindingStateSeqNum: '0' }, { ...actionRow, bindingStateSeqNum: Number.MAX_SAFE_INTEGER + 1 },
      { ...actionRow, bindingStateTimestamp: 'yesterday' }]) {
      expect(decodeBindingHealth({ Link: row }, 'action').size).toBe(0);
    }
    for (const row of [{ ...eventRow, eventPoint: undefined }, { ...eventRow, event: 'Other' },
      { ...eventRow, bindingState: undefined }, { ...eventRow, status: 'Empty' },
      { ...eventRow, eventPoint: 'unbound', event: 'unbound', bindingState: 'Empty', status: 'Empty' }]) {
      expect(decodeBindingHealth({ Link: row }, 'event').size).toBe(0);
    }
    expect(decodeBindingHealth({ Link: actionRow, LINK: null }, 'action').size).toBe(0);
    expect(decodeBindingHealth({ LINK: null, Link: actionRow }, 'action').size).toBe(0);
    expect(decodeBindingHealth({ Link: { ...eventRow, node: 'unbound' } }, 'event').size).toBe(1);
    expect(decodeBindingHealth({ Link: { ...actionRow, action: 'Start \u{1f680}' } }, 'action').get(localNodeKey('Link'))?.endpoint).toBe('Start \u{1f680}');
    expect(decodeBindingHealth({ Link: { ...actionRow, bindingState: 'FutureState' } }, 'action').get(localNodeKey('Link'))?.state).toBe('FutureState');
  });

  it('does not use inherited fields and bounds oversized collections', () => {
    expect(decodeBindingHealth(Object.create({ Link: actionRow }), 'action').size).toBe(0);
    expect(decodeBindingHealth({ Link: Object.create(actionRow) }, 'action').size).toBe(0);
    const oversized = Object.fromEntries(Array.from({ length: 8193 }, (_, index) => [`Alias ${index}`, null]));
    expect(decodeBindingHealth({ Link: actionRow, ...oversized }, 'action').size).toBe(0);
  });
});

describe('binding health transitions', () => {
  const scope: BindingHealthScope = {
    ownerKey: localNodeKey('Owner'), alias: 'Link', kind: 'action', node: 'Fixture Target', endpoint: 'Start',
    routeKey: 'owner-route-epoch-1', configurationRevision: 1
  };
  const request = (generation: number, currentScope = scope): BindingHealthRequest => ({ scope: currentScope, generation });
  const sample = (state: string, seq = 0, target = {}): BindingHealthSample => ({
    node: 'fixture-target', endpoint: 'START', state, seq, ...target
  });
  const policy = { graceMs: 10_000, maxAgeMs: 20_000 };
  const apply = (previous: ReturnType<typeof reduceBindingHealth>, generation: number, observedAt: number, evidence?: BindingHealthSample) => {
    const current = request(generation);
    return reduceBindingHealth(previous, current, { ...current, observedAt, ...(evidence && { sample: evidence }) }, policy);
  };

  it('classifies only the observed state and kind, not execution or delivery', () => {
    expect(classifyBindingHealthState('Wired', 'action')).toBe('wired');
    expect(classifyBindingHealthState('Empty', 'event')).toBe('transitional');
    expect(classifyBindingHealthState('Resolved', 'action')).toBe('transitional');
    expect(classifyBindingHealthState('ResolutionFailure', 'event')).toBe('fault');
    expect(classifyBindingHealthState('MissingActionPoint', 'action')).toBe('fault');
    expect(classifyBindingHealthState('MissingEventPoint', 'event')).toBe('fault');
    expect(classifyBindingHealthState('MissingActionPoint', 'event')).toBe('unknown');
    expect(classifyBindingHealthState('MissingEventPoint', 'action')).toBe('unknown');
    expect(classifyBindingHealthState('FutureState', 'event')).toBe('unknown');
    expect(classifyBindingHealthState(undefined, 'event')).toBe('unknown');
  });

  it('waits for an independent repeat after grace and clears a fault on a wired transition', () => {
    const initial = apply(undefined, 1, 1000, sample('Empty'));
    expect(initial?.status).toBe('transitional');
    expect(bindingHealthAt(initial, scope, 11_000, policy.maxAgeMs)).toBe('transitional');
    expect(apply(initial, 1, 11_100, sample('Empty'))).toBe(initial);
    const early = apply(initial, 2, 10_999, sample('Empty'));
    expect(early?.status).toBe('transitional');
    const repeated = apply(early, 3, 11_000, sample('Empty'));
    expect(repeated?.status).toBe('fault');
    expect(repeated?.sample?.state).toBe('Empty');
    const wired = apply(repeated, 4, 11_001, sample('Wired', 2));
    expect(wired?.status).toBe('wired');
    expect(bindingHealthAt(wired, scope, 31_002, policy.maxAgeMs)).toBe('unknown');
  });

  it('does not carry grace across an expired, missing or changed state sample', () => {
    const initial = apply(undefined, 1, 1000, sample('Empty'));
    expect(apply(initial, 2, 22_000, sample('Empty'))?.status).toBe('transitional');
    const missing = apply(initial, 2, 2000);
    expect(missing?.status).toBe('unknown');
    expect(apply(missing, 3, 13_000, sample('Empty'))?.status).toBe('transitional');
    expect(apply(initial, 2, 13_000, sample('Resolved', 1))?.status).toBe('transitional');
    expect(apply(initial, 2, 13_000, sample('Empty', 1))?.status).toBe('transitional');
  });

  it('rejects stale request results across retarget, same-endpoint revision, route, kind and owner', () => {
    const currentFault = apply(undefined, 1, 1000, sample('ResolutionFailure', 10));
    const observation = { ...request(2), observedAt: 2000, sample: sample('Wired', 11) };
    expect(reduceBindingHealth(currentFault, request(3), observation, policy)).toBe(currentFault);
    for (const diff of [{ configurationRevision: 2 }, { node: 'Replacement' }, { endpoint: 'Other' },
      { routeKey: 'new route' }, { ownerKey: localNodeKey('Other Owner') }, { kind: 'event' as const }, { alias: 'Other Alias' }]) {
      const changed = { ...scope, ...diff };
      expect(bindingHealthAt(currentFault, changed, 2000, policy.maxAgeMs)).toBe('unknown');
      expect(reduceBindingHealth(currentFault, request(2, changed), observation, policy)).toBeUndefined();
    }
    expect(apply(currentFault, 2, 2000, sample('ResolutionFailure', 12, { endpoint: 'Old endpoint' }))?.status).toBe('unknown');
    expect(apply(currentFault, 2, 2000, sample('Wired', 12, { node: 'Other node' }))?.status).toBe('unknown');
    expect(apply(currentFault, 2, 999, sample('Wired', 12))).toBe(currentFault);
  });

  it('keeps caller and subscriber evidence separate for the same owner, alias and target', () => {
    const eventScope = { ...scope, kind: 'event' } as const;
    const actionRequest = request(1);
    const eventRequest = request(1, eventScope);
    const endpoint = { event: 'Start', eventPoint: 'Start', status: 'ResolutionFailure', bindingState: 'ResolutionFailure' };
    const action = decodeBindingHealth({ Link: actionRow, 'Other Link': { ...actionRow, name: 'Other Link' } }, 'action');
    const event = decodeBindingHealth({ Link: { ...eventRow, ...endpoint } }, 'event');
    const alias = localNodeKey('Link');
    const actionObservation = { ...actionRequest, observedAt: 1000, sample: action.get(alias)! };
    const eventObservation = { ...eventRequest, observedAt: 1000, sample: event.get(alias)! };
    expect(action.get(localNodeKey('Other Link'))).toEqual(action.get(alias));
    expect(reduceBindingHealth(undefined, actionRequest, actionObservation, policy)?.status).toBe('wired');
    expect(reduceBindingHealth(undefined, eventRequest, eventObservation, policy)?.status).toBe('fault');
    expect(reduceBindingHealth(undefined, actionRequest, eventObservation, policy)).toBeUndefined();
  });

  it('uses both Java watermarks without treating a reset or conflicting snapshot as current', () => {
    const wired = sample('Wired', 10, { timestamp });
    const initial = apply(undefined, 1, 1000, wired);
    for (const invalid of [sample('Empty', 0), sample('ResolutionFailure', 11, { timestamp: '2024-01-01T00:00:00.000Z' }),
      sample('ResolutionFailure', 10, { timestamp }), sample('ResolutionFailure', 11)]) {
      const rejected = apply(initial, 2, 2000, invalid);
      expect(rejected?.status).toBe('unknown');
      expect(rejected?.sample).toBeUndefined();
      expect(apply(rejected, 3, 3000, wired)?.status).toBe('unknown');
      expect(apply(rejected, 3, 3000, sample('ResolutionFailure', 11, { timestamp }))?.status).toBe('fault');
    }
    const restarted = request(3, { ...scope, routeKey: 'verified-restart' });
    const afterRestart = reduceBindingHealth(initial, restarted, { ...restarted, observedAt: 3000, sample: sample('Empty', 0) }, policy);
    expect(afterRestart?.sample?.seq).toBe(0);
    expect(afterRestart?.status).toBe('transitional');
  });
});

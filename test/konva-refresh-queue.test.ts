import { describe, expect, it } from 'vitest';
import type { EnrichmentClock } from '../src/experiments/konva-canvas/enrichment-limiter';
import {
  REFRESH_REQUEST_SPACING_MS as spacing, RefreshQueue, type RefreshJob, type RefreshQueueOptions, type RefreshStatusKind
} from '../src/experiments/konva-canvas/refresh-queue';

function virtualTime() {
  let now = 0;
  let next = 0;
  let maxTimers = 0;
  const timers = new Map<number, { callback: () => void; at: number }>();
  const clock: EnrichmentClock = {
    now: () => now,
    setTimer(callback, delay) {
      const id = next++;
      timers.set(id, { callback, at: now + delay });
      maxTimers = Math.max(maxTimers, timers.size);
      return id;
    },
    clearTimer(id) { timers.delete(id); }
  };
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  return {
    clock,
    get timers() { return timers.size; },
    get maxTimers() { return maxTimers; },
    async advance(duration: number) {
      const end = now + duration;
      await flush();
      for (let turns = 0; turns < 10_000; turns += 1) {
        const nextTimer = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!nextTimer || nextTimer[1].at > end) { now = end; return; }
        const [id, { at, callback }] = nextTimer;
        timers.delete(id);
        now = at;
        callback();
        await flush();
      }
      throw new Error('Virtual timer loop did not make progress');
    }
  };
}

function ownerMap(entries: [string, ...RefreshStatusKind[]][]) {
  return new Map(entries.map(([key, ...kinds]) => [key, new Set(kinds)]));
}

function harness(run: RefreshQueueOptions['run'] = async () => true) {
  const time = virtualTime();
  const starts: (RefreshJob & { at: number; signal: AbortSignal })[] = [];
  const queue = new RefreshQueue({ clock: time.clock, run(job, signal) {
    starts.push({ ...job, at: time.clock.now(), signal });
    return run(job, signal);
  } });
  return { time, starts, queue, jobs: () => starts.map(({ key, kind, priority }) => [key, kind, priority]) };
}

function deferred() {
  let finish!: (result: boolean) => void;
  const promise = new Promise<boolean>((resolve) => { finish = resolve; });
  return { finish, promise };
}

describe('RefreshQueue', () => {
  it.each([634, 1128])('covers %i rolling owners and configured statuses without starving either inventory', async (count) => {
    const { queue, time, starts } = harness();
    const owners = ownerMap(Array.from({ length: count }, (_, i) => [`owner-${i}`, i % 2 ? 'event' : 'action']));
    queue.setOwners(owners);
    queue.resume();
    // Owner slots and both inventory streams share starts; allow for their overhead.
    await time.advance(count * 2 * spacing * 1.08);
    const byKind = (kind: RefreshJob['kind']) => starts.filter((item) => item.kind === kind);
    for (const [kind, expected] of [['bindings', count], ['action', count / 2], ['event', count / 2]] as const) {
      const firstSweep = byKind(kind).slice(0, expected);
      expect(new Set(firstSweep.map(({ key }) => key)).size).toBe(expected);
      if (kind === 'action' || kind === 'event') {
        expect(firstSweep.every(({ key }) => owners.get(key)?.has(kind))).toBe(true);
      }
    }
    for (const [kind, interval] of [['local', 60_000], ['http', 120_000]] as const) {
      const inventory = byKind(kind);
      expect(inventory.length).toBeGreaterThan(20);
      expect(inventory[0]!.at).toBeGreaterThanOrEqual(interval);
      expect(inventory[0]!.at).toBeLessThanOrEqual(interval + spacing);
      for (const [i, { at }] of inventory.slice(1).entries()) {
        expect(at - inventory[i]!.at).toBeGreaterThanOrEqual(interval);
        expect(at - inventory[i]!.at).toBeLessThanOrEqual(interval + spacing);
      }
    }
    expect(starts.slice(1).every(({ at }, i) => at - starts[i]!.at >= spacing)).toBe(true);
    expect(time.maxTimers).toBe(1);
  });

  it('maintains independent inventory cadence even with no owners', async () => {
    const { queue, time, starts } = harness();
    await time.advance(1_000_000);
    expect(starts).toHaveLength(0);
    expect(time.timers).toBe(0);
    queue.resume();
    await time.advance(181_000);
    expect(starts.map(({ key, kind, at }) => [key, kind, at - 1_000_000])).toEqual([
      ['', 'local', 60_000], ['', 'local', 120_000], ['', 'http', 122_000], ['', 'local', 180_000]
    ]);
  });

  it('does not accelerate inventory polling after failed inventory reads', async () => {
    const { queue, time, starts } = harness(async () => false);
    queue.resume();
    await time.advance(600_000);
    for (const [kind, interval] of [['local', 60_000], ['http', 120_000]] as const) {
      const attempts = starts.filter((job) => job.kind === kind);
      expect(attempts.length).toBeGreaterThan(2);
      expect(attempts.slice(1).every(({ at }, i) => at - attempts[i]!.at >= interval)).toBe(true);
    }
  });

  it('credits only seeded bindings for the next interval, leaving status and new owners immediately eligible', async () => {
    const { queue, time, starts, jobs } = harness();
    queue.setOwners(ownerMap([['scanned', 'action']]));
    await time.advance(7_000);
    queue.seedChecks(new Set(['scanned', 'unseen']));
    queue.setOwners(ownerMap([['scanned', 'action'], ['unseen']]));
    queue.inspect('scanned', 'scanned');
    queue.resume();
    await time.advance(59_999);
    expect(jobs()).toEqual([['scanned', 'action', 'inspector'], ['unseen', 'bindings', 'background']]);
    await time.advance(2 * spacing + 1);
    expect(starts.find(({ key, kind }) => key === 'scanned' && kind === 'bindings')).toMatchObject({
      at: 67_000 + spacing, priority: 'inspector'
    });
  });

  it('seeds a scan check without consuming queued manual or save intents', async () => {
    const { queue, time, jobs } = harness();
    queue.setOwners(ownerMap([['clicked'], ['saved', 'event']]));
    queue.request('clicked', 'manual');
    queue.request('saved', 'save');
    queue.seedChecks(['clicked', 'saved']);
    queue.resume();
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([
      ['clicked', 'bindings', 'manual'], ['saved', 'bindings', 'save'], ['saved', 'event', 'save']
    ]);
  });

  it('coalesces manual clicks before, during, and just after a fast targeted refresh', async () => {
    const { queue, time, jobs } = harness();
    queue.setOwners(ownerMap([['A', 'action', 'event'], ['B']]));
    queue.setBackground(false);
    queue.resume();
    queue.request('unknown', 'manual');
    for (let i = 0; i < 10; i += 1) queue.request('A', 'manual');
    await time.advance(0);
    queue.request('A', 'manual');
    await time.advance(spacing);
    queue.request('A', 'manual');
    await time.advance(spacing);
    queue.request('B', 'manual');
    await time.advance(spacing);
    await time.advance(1);
    queue.request('B', 'manual');
    await time.advance(120_000);
    expect(jobs()).toEqual([
      ['A', 'bindings', 'manual'], ['A', 'action', 'manual'], ['A', 'event', 'manual'], ['B', 'bindings', 'manual']
    ]);
    expect(time.timers).toBe(0);
  });

  it('prioritizes dirty owners, then the inspected subject and actual binding owner without a focus loop', async () => {
    const { queue, time, jobs } = harness();
    queue.setOwners(ownerMap([['ordinary', 'action'], ['owner', 'event'], ['subject'], ['dirty']]));
    queue.inspect('subject', 'owner');
    queue.request('dirty', 'save');
    queue.resume();
    await time.advance(2 * spacing);
    for (let i = 0; i < 100; i += 1) {
      queue.inspect('subject', i % 2 ? 'owner' : undefined);
    }
    await time.advance(10 * spacing);
    expect(jobs()).toEqual([
      ['dirty', 'bindings', 'save'], ['owner', 'event', 'inspector'], ['subject', 'bindings', 'inspector'],
      ['ordinary', 'bindings', 'background'], ['ordinary', 'action', 'background'], ['owner', 'bindings', 'background']
    ]);
    expect(time.maxTimers).toBe(1);
  });

  it('makes progress on both inventory and ordinary owners under recurring saves', async () => {
    const { queue, time, starts } = harness();
    const ordinary = Array.from({ length: 20 }, (_, i): [string] => [`ordinary-${i}`]);
    const dirty = Array.from({ length: 10 }, (_, i): [string] => [`dirty-${i}`]);
    queue.setOwners(ownerMap([...ordinary, ...dirty]));
    queue.resume();
    for (let i = 0; i < 150; i += 1) {
      for (const [key] of dirty) queue.request(key, 'save');
      await time.advance(spacing);
    }
    expect(starts[0]).toMatchObject({ priority: 'save' });
    expect(new Set(starts.filter(({ key }) => key.startsWith('ordinary')).map(({ key }) => key))).toEqual(
      new Set(ordinary.map(([key]) => key))
    );
    expect(starts.filter(({ kind }) => kind === 'local').length).toBeGreaterThanOrEqual(4);
    expect(starts.filter(({ kind }) => kind === 'http').length).toBeGreaterThanOrEqual(2);
  });

  it('invalidates an in-flight result on save, folds bursts into one follow-up, and waits for actual settlement', async () => {
    const stale = deferred();
    const { queue, time, starts, jobs } = harness((job) => job.priority === 'manual' ? stale.promise : Promise.resolve(true));
    queue.setOwners(ownerMap([['A', 'action']]));
    queue.setBackground(false);
    queue.request('A', 'manual');
    queue.resume();
    await time.advance(0);
    for (let i = 0; i < 100; i += 1) queue.request('A', 'save');
    expect(starts[0]!.signal.aborted).toBe(true);
    await time.advance(10_000);
    expect(starts).toHaveLength(1);
    stale.finish(false);
    await time.advance(spacing);
    expect(jobs()).toEqual([
      ['A', 'bindings', 'manual'], ['A', 'bindings', 'save'], ['A', 'action', 'save']
    ]);
    expect(starts[1]!.signal.aborted).toBe(false);
  });

  it.each([['manual', 'other'], ['save', 'rolling']] as const)(
    'lets %s preempt an abort-insensitive rolling callback without opening a second rolling lane', async (reason, key) => {
      const stale = deferred();
      const urgent = deferred();
      const { queue, time, starts, jobs } = harness(({ key: runningKey, priority }) => {
        if (priority === reason) return urgent.promise;
        return runningKey === 'rolling' ? stale.promise : Promise.resolve(true);
      });
      queue.setOwners(ownerMap([['rolling'], ['other'], ['third']]));
      queue.resume();
      await time.advance(0);
      queue.request(key, reason);
      if (reason === 'save') expect(starts[0]!.signal.aborted).toBe(true);
      await time.advance(spacing - 1);
      expect(starts).toHaveLength(1);
      await time.advance(1);
      expect(jobs()).toEqual([['rolling', 'bindings', 'background'], [key, 'bindings', reason]]);
      expect(starts[0]!.signal.aborted).toBe(true);
      urgent.finish(true);
      await time.advance(10 * spacing);
      expect(starts).toHaveLength(2);
      stale.finish(true);
      await time.advance(0);
      // The late result cannot mark a preempted owner's background check fresh.
      expect(starts[2]).toMatchObject({ key: key === 'rolling' ? 'other' : 'rolling', kind: 'bindings' });
    }
  );

  it('does not let settlement of rolling work release an active targeted slot', async () => {
    const stale = deferred();
    const urgent = deferred();
    const { queue, time, starts, jobs } = harness(({ key }) => key === 'rolling' ? stale.promise
      : key === 'urgent' ? urgent.promise : Promise.resolve(true));
    queue.setOwners(ownerMap([['rolling'], ['urgent'], ['next']]));
    queue.resume();
    await time.advance(0);
    queue.request('urgent', 'manual');
    await time.advance(spacing);
    queue.request('next', 'manual');
    stale.finish(false);
    await time.advance(10 * spacing);
    expect(starts).toHaveLength(2);
    urgent.finish(true);
    await time.advance(0);
    expect(jobs().slice(1)).toEqual([['urgent', 'bindings', 'manual'], ['next', 'bindings', 'manual']]);
  });

  it('bounds post-save retries even while background is paused, then allows an explicit retry', async () => {
    let failures = 3;
    const { queue, time, starts, jobs } = harness(async ({ kind }) => kind !== 'bindings' || failures-- <= 0);
    queue.setBackground(false);
    queue.setOwners(ownerMap([['A', 'action']]));
    queue.resume();
    queue.request('A', 'save');
    await time.advance(120_000);
    expect(jobs()).toEqual(Array.from({ length: 3 }, () => ['A', 'bindings', 'save']));
    expect(starts[1]!.at - starts[0]!.at).toBeGreaterThanOrEqual(spacing);
    expect(starts[1]!.at - starts[0]!.at).toBeLessThan(2_400);
    expect(starts[2]!.at - starts[1]!.at).toBeGreaterThanOrEqual(4_000);
    expect(starts[2]!.at - starts[1]!.at).toBeLessThan(4_800);
    expect(time.timers).toBe(0);
    queue.request('A', 'manual');
    await time.advance(spacing);
    expect(jobs().slice(-2)).toEqual([['A', 'bindings', 'manual'], ['A', 'action', 'manual']]);
  });

  it('defers skipped rolling attempts without increasing or clearing prior failure backoff', async () => {
    const outcomes = [false, 'deferred', 'deferred', false, true] as const;
    let attempt = 0;
    const { queue, time, starts } = harness(async ({ key }) => key === 'A' ? outcomes[attempt++] ?? true : true);
    queue.setOwners(ownerMap([['A'], ['B']]));
    queue.resume();
    await time.advance(130_000);
    const reads = starts.filter(({ key }) => key === 'A').map(({ at }) => at);
    expect(reads[1]! - reads[0]!).toBeGreaterThanOrEqual(30_000);
    expect(reads[2]! - reads[1]!).toBe(5_000);
    expect(reads[3]! - reads[2]!).toBe(5_000);
    expect(reads[4]! - reads[3]!).toBeGreaterThanOrEqual(60_000);
    expect(reads[4]! - reads[3]!).toBeLessThan(72_000 + spacing);
    expect(starts.some(({ key }) => key === 'B')).toBe(true);
  });

  it('retains a deferred save and its deferred status check without spending failure retries', async () => {
    const outcomes = ['deferred', 'deferred', 'deferred', false, false, true, 'deferred', true] as const;
    let attempt = 0;
    const { queue, time, jobs, starts } = harness(async () => outcomes[attempt++] ?? false);
    queue.setOwners(ownerMap([['A', 'action']]));
    queue.setBackground(false);
    queue.request('A', 'save');
    queue.resume();
    await time.advance(60_000);
    expect(jobs()).toEqual([
      ...Array.from({ length: 6 }, () => ['A', 'bindings', 'save']),
      ['A', 'action', 'save'], ['A', 'action', 'save']
    ]);
    expect(starts[7]!.at - starts[6]!.at).toBe(5_000);
    expect(time.timers).toBe(0);
  });

  it('backs off per job with jitter and a cap, without blocking healthy lanes, and resets on success', async () => {
    let healthy = false;
    const { queue, time, starts } = harness(async ({ key }) => {
      if (key === 'flaky' && !healthy) throw new Error('mock transport rejection');
      return key !== 'other';
    });
    queue.setOwners(ownerMap([['flaky'], ['other'], ['healthy', 'event']]));
    queue.resume();
    await time.advance(2_900_000);
    const forKey = (key: string) => starts.filter((job) => job.key === key && job.kind === 'bindings').map(({ at }) => at);
    const gaps = (times: number[]) => times.slice(1).map((at, i) => at - times[i]!);
    const flaky = gaps(forKey('flaky'));
    const other = gaps(forKey('other'));
    expect(flaky.length).toBeGreaterThanOrEqual(6);
    expect(flaky.slice(0, 5)).not.toEqual(other.slice(0, 5));
    for (const [i, base] of [30_000, 60_000, 120_000, 300_000, 600_000, 900_000].entries()) {
      expect(flaky[i]).toBeGreaterThanOrEqual(base);
      expect(flaky[i]).toBeLessThanOrEqual(Math.min(900_000, base * 1.2) + 2 * spacing);
    }
    expect(forKey('healthy').length).toBeGreaterThan(40);
    healthy = true;
    queue.request('flaky', 'manual');
    await time.advance(66_000);
    const [reset] = gaps(forKey('flaky')).slice(-1);
    expect(reset).toBeGreaterThanOrEqual(60_000);
    expect(reset).toBeLessThanOrEqual(60_000 + 2 * spacing);
  });

  it('aborts periodic traffic on Pause without losing explicit requests, and resumes with no catch-up burst', async () => {
    const stale = deferred();
    const { queue, time, starts, jobs } = harness((job) => job.key === 'A' && job.priority === 'background'
      ? stale.promise : Promise.resolve(true));
    queue.setOwners(ownerMap([['A'], ['B']]));
    queue.resume();
    await time.advance(0);
    queue.setBackground(false);
    expect(starts[0]!.signal.aborted).toBe(true);
    queue.request('B', 'manual');
    await time.advance(5 * 60_000);
    expect(jobs()).toEqual([['A', 'bindings', 'background'], ['B', 'bindings', 'manual']]);
    stale.finish(false);
    await time.advance(120_000);
    expect(jobs()).toEqual([['A', 'bindings', 'background'], ['B', 'bindings', 'manual']]);
    expect(time.timers).toBe(0);
    queue.setBackground(true);
    await time.advance(10_000);
    expect(jobs().slice(2)).toEqual([
      ['', 'local', 'background'], ['', 'http', 'background'], ['A', 'bindings', 'background'], ['B', 'bindings', 'background']
    ]);
    expect(starts.slice(3).every(({ at }, i) => at - starts[i + 2]!.at >= spacing)).toBe(true);
  });

  it('retains bounded dirty keys while suspended and makes disposal permanent against a late settlement', async () => {
    const old = deferred();
    const dirty = deferred();
    const { queue, time, starts, jobs } = harness(({ key }) => key === 'A' ? old.promise : dirty.promise);
    queue.setOwners(ownerMap([['A', 'action'], ['B', 'event']]));
    queue.request('A', 'manual');
    await time.advance(120_000);
    expect(starts).toHaveLength(0);
    queue.resume();
    await time.advance(0);
    queue.suspend();
    expect(starts[0]!.signal.aborted).toBe(true);
    for (let i = 0; i < 100; i += 1) queue.request('B', 'save');
    queue.setOwners(ownerMap([['B', 'event']]));
    await time.advance(120_000);
    expect(time.timers).toBe(0);
    queue.resume();
    queue.resume();
    await time.advance(30_000);
    expect(starts).toHaveLength(1);
    old.finish(true);
    await time.advance(0);
    expect(jobs()).toEqual([['A', 'bindings', 'manual'], ['B', 'bindings', 'save']]);
    queue.dispose();
    expect(starts[1]!.signal.aborted).toBe(true);
    dirty.finish(true);
    queue.resume();
    queue.request('B', 'manual');
    await time.advance(300_000);
    expect(starts).toHaveLength(2);
    expect(time.timers).toBe(0);
  });

  it('restarts cancelled explicit work after suspension and does not cancel it on background pause', async () => {
    const first = deferred();
    let attempts = 0;
    const { queue, time, starts, jobs } = harness(() => ++attempts === 1 ? first.promise : Promise.resolve(true));
    queue.setOwners(ownerMap([['A', 'event']]));
    queue.request('A', 'save');
    queue.resume();
    await time.advance(0);
    queue.setBackground(false);
    expect(starts[0]!.signal.aborted).toBe(false);
    queue.suspend();
    expect(starts[0]!.signal.aborted).toBe(true);
    first.finish(true);
    await time.advance(120_000);
    expect(starts).toHaveLength(1);
    queue.resume();
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([['A', 'bindings', 'save'], ['A', 'bindings', 'save'], ['A', 'event', 'save']]);
    expect(time.timers).toBe(0);
  });

  it('uses current configured kinds after a targeted read and cancels removed kind work', async () => {
    const first = deferred();
    const status = deferred();
    const { queue, time, starts, jobs } = harness(({ kind }) => kind === 'bindings' ? first.promise : status.promise);
    queue.setOwners(ownerMap([['A', 'event']]));
    queue.setBackground(false);
    queue.request('A', 'save');
    queue.resume();
    await time.advance(0);
    queue.setOwners(ownerMap([['A', 'action']]));
    first.finish(true);
    await time.advance(spacing);
    expect(jobs()).toEqual([['A', 'bindings', 'save'], ['A', 'action', 'save']]);
    queue.setOwners(ownerMap([['A']]));
    expect(starts[1]!.signal.aborted).toBe(true);
    status.finish(true);
    await time.advance(120_000);
    expect(starts).toHaveLength(2);
    expect(time.timers).toBe(0);
  });
});

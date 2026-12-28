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

function harness(run: RefreshQueueOptions['run'] = async () => true, inView?: RefreshQueueOptions['inView'],
  retryAt?: RefreshQueueOptions['retryAt']) {
  const time = virtualTime();
  const starts: (RefreshJob & { at: number; signal: AbortSignal })[] = [];
  const queue = new RefreshQueue({ clock: time.clock, ...(inView ? { inView } : {}), ...(retryAt ? { retryAt } : {}), run(job, signal) {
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
  it('completes each admitted targeted config before a burst can evict its schema continuation', async () => {
    const configured = new Set<string>();
    const keys = Array.from({ length: 6 }, (_, i) => `owner-${i}`);
    const { queue, starts, time } = harness(({ key }) => new Promise(resolve => {
      time.clock.setTimer(() => {
        if (configured.delete(key)) resolve(true);
        else { configured.add(key); resolve('continue'); }
      }, 5);
    }));
    queue.setOwners(ownerMap(keys.map(key => [key])));
    for (const key of keys) queue.request(key, 'manual');
    queue.resume();
    await time.advance(12 * spacing);
    expect(starts.filter(job => job.priority === 'manual').map(job => job.key)).toEqual(keys.flatMap(key => [key, key]));
    queue.dispose();
  });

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

  it('prioritizes inspected and visible scan statuses while giving offscreen statuses a turn', async () => {
    const samples: string[] = [];
    const { queue, time, jobs, starts } = harness(async () => true, (key) => {
      samples.push(key);
      return key.startsWith('visible');
    });
    queue.beginScan();
    queue.resume();
    await time.advance(0);
    expect(jobs()).toEqual([]);
    for (const [key, kinds] of ownerMap([
      ['offscreen', 'action'], ['visible-1', 'action', 'event'], ['visible-2', 'event'], ['visible-3', 'action'],
      ['inspected', 'event']
    ])) queue.scanOwner(key, kinds);
    queue.inspect('offscreen', 'inspected');
    await time.advance(0);
    expect(samples).toEqual(['offscreen', 'visible-1', 'visible-2', 'visible-3', 'inspected']);
    await time.advance(5 * spacing);
    expect(jobs()).toEqual([
      ['inspected', 'event', 'inspector'], ['visible-1', 'action', 'background'], ['visible-1', 'event', 'background'],
      ['visible-2', 'event', 'background'], ['offscreen', 'action', 'background'], ['visible-3', 'action', 'background']
    ]);
    expect(starts.map(({ at }) => at)).toEqual(Array.from({ length: 6 }, (_, i) => i * spacing));
    expect(time.maxTimers).toBe(1);
  });

  it('isolates scan admission from the normal snapshot, overdue inventory, and queued intents', async () => {
    const { queue, time, jobs } = harness();
    const owners = ownerMap([['accepted', 'action', 'event'], ['old', 'event'], ['unadmitted', 'event'], ['new', 'action']]);
    queue.setOwners(ownerMap([['accepted', 'action', 'event'], ['old', 'event']]));
    queue.request('old', 'save');
    queue.resume(); // Initialize the regular inventory deadlines before the scan.
    queue.beginScan();
    queue.setOwners(ownerMap([['accepted', 'action', 'event'], ['old', 'event'], ['unadmitted', 'event']]));
    queue.resume();
    await time.advance(130_000);
    expect(jobs()).toEqual([]);

    queue.scanOwner('accepted', new Set(['event']));
    queue.request('accepted', 'manual');
    await time.advance(0);
    queue.scanOwner('new', new Set(['action']));
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([['accepted', 'event', 'background'], ['new', 'action', 'background']]);

    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan(); // Wake an already resumed queue.
    await time.advance(10 * spacing);
    expect(jobs().filter(([, , priority]) => priority === 'manual' || priority === 'save')).toEqual([
      ['old', 'bindings', 'save'], ['old', 'event', 'save'], ['accepted', 'bindings', 'manual'],
      ['accepted', 'action', 'manual'], ['accepted', 'event', 'manual']
    ]);
    expect(jobs()).toContainEqual(['', 'local', 'background']);
    expect(jobs()).toContainEqual(['', 'http', 'background']);
  });

  it('starts initial inventory deadlines at the end of startup scan even if still suspended', async () => {
    const { queue, time, starts } = harness();
    queue.beginScan();
    queue.resume();
    await time.advance(130_000);
    expect(starts).toHaveLength(0);
    queue.suspend();
    queue.endScan();
    await time.advance(20_000);
    expect(time.timers).toBe(0);
    queue.resume();
    await time.advance(39_999);
    expect(starts).toHaveLength(0);
    await time.advance(60_001 + spacing);
    expect(starts.map(({ kind, at }) => [kind, at])).toEqual([
      ['local', 190_000], ['local', 250_000], ['http', 250_000 + spacing]
    ]);
  });

  it('suspends an active targeted job at scan start and retries its intent only after the scan', async () => {
    const stale = deferred();
    let attempts = 0;
    const { queue, time, jobs, starts } = harness(({ priority }) => priority === 'save' && ++attempts === 1
      ? stale.promise : Promise.resolve(true));
    const owners = ownerMap([['saved'], ['accepted', 'event']]);
    queue.setOwners(owners);
    queue.request('saved', 'save');
    queue.resume();
    await time.advance(0);
    queue.beginScan();
    expect(starts[0]!.signal.aborted).toBe(true);
    queue.scanOwner('accepted', new Set(['event']));
    queue.resume();
    await time.advance(2 * spacing);
    expect(starts).toHaveLength(1);
    stale.finish(true);
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([['saved', 'bindings', 'save'], ['accepted', 'event', 'background']]);
    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan();
    await time.advance(0);
    expect(jobs()[2]).toEqual(['saved', 'bindings', 'save']);
  });

  it('keeps scan admission across pauses but clears it for a new scan', async () => {
    const first = deferred();
    const second = deferred();
    let attempts = 0;
    const { queue, time, jobs, starts } = harness(() => {
      attempts += 1;
      return attempts === 1 ? first.promise : attempts === 2 ? second.promise : Promise.resolve(true);
    });
    queue.beginScan();
    queue.scanOwner('A', new Set(['action']));
    queue.resume();
    await time.advance(0);
    queue.setBackground(false);
    expect(starts[0]!.signal.aborted).toBe(true);
    queue.request('A', 'save');
    queue.scanOwner('B', new Set(['event']));
    first.finish(true);
    await time.advance(10 * spacing);
    expect(jobs()).toEqual([['A', 'action', 'background']]);
    expect(time.timers).toBe(0);
    queue.setBackground(true);
    await time.advance(0);
    queue.suspend();
    expect(starts[1]!.signal.aborted).toBe(true);
    second.finish(true);
    await time.advance(10 * spacing);
    expect(starts).toHaveLength(2);
    queue.resume();
    await time.advance(0);
    expect(starts[2]).toMatchObject({ key: 'A', kind: 'action' });

    queue.beginScan();
    queue.resume();
    await time.advance(120_000);
    expect(starts).toHaveLength(3);
    queue.scanOwner('B', new Set(['event']));
    await time.advance(0);
    expect(starts[3]).toMatchObject({ key: 'B', kind: 'event' });
    queue.dispose();
    queue.beginScan();
    queue.scanOwner('C', new Set(['action']));
    queue.resume();
    await time.advance(120_000);
    expect(starts).toHaveLength(4);
    expect(time.timers).toBe(0);
  });

  it('retains status freshness and failure backoff through unchanged readmission and handoff', async () => {
    const { queue, time, starts } = harness(async ({ key }) => key === 'healthy');
    const owners = ownerMap([['healthy', 'action'], ['failing', 'event']]);
    queue.beginScan();
    for (const [key, kinds] of owners) queue.scanOwner(key, kinds);
    queue.resume();
    await time.advance(12_000);
    queue.scanOwner('healthy', new Set());
    for (const [key, kinds] of owners) queue.scanOwner(key, kinds);
    await time.advance(8_000);
    expect(starts).toHaveLength(2);
    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan();
    await time.advance(39_999);
    expect(starts.map(({ key, kind }) => [key, kind])).toEqual([
      ['healthy', 'action'], ['failing', 'event'], ['failing', 'event']
    ]);
    expect(starts[2]!.at - starts[1]!.at).toBeGreaterThanOrEqual(30_000);
    expect(starts[2]!.at - starts[1]!.at).toBeLessThan(36_000);
    await time.advance(1);
    expect(starts[3]).toMatchObject({ at: 60_000, key: 'healthy', kind: 'action' });
  });

  it('preserves in-flight status and its freshness while serving an unrelated intent queued during scan', async () => {
    const status = deferred();
    let attempts = 0;
    const { queue, time, starts, jobs } = harness(({ kind }) => kind === 'action' && ++attempts === 1
      ? status.promise : Promise.resolve(true));
    queue.beginScan();
    queue.scanOwner('scan', new Set(['action']));
    queue.resume();
    await time.advance(0);
    queue.setOwners(ownerMap([['scan', 'action'], ['target']]));
    queue.seedChecks(['scan', 'target']);
    queue.request('target', 'manual');
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([['scan', 'action', 'background']]);
    queue.endScan();
    await time.advance(3 * spacing);
    expect(starts[0]!.signal.aborted).toBe(false);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toMatchObject({ at: 2 * spacing, key: 'target', kind: 'bindings', priority: 'manual' });

    status.finish(true);
    await time.advance(60_000);
    expect(starts.filter(({ kind }) => kind === 'action').map(({ at }) => at)).toEqual([0, 5 * spacing + 60_000]);
  });

  it('serves new manual and save intents when handed-off status is stuck waiting for background admission', async () => {
    const backgroundAdmission = deferred();
    const { queue, time, starts, jobs } = harness(({ key }) => {
      // The first status times out logically, but its abort-insensitive fetch
      // still holds the physical background lane. The next has no admission deadline.
      if (key === 'timed-out') return new Promise<boolean>(resolve => time.clock.setTimer(() => resolve(false), 3_000));
      if (key === 'waiting') return backgroundAdmission.promise;
      return Promise.resolve(true);
    });
    const owners = ownerMap([['timed-out', 'action'], ['waiting', 'event'], ['manual'], ['save'], ['next', 'event']]);
    queue.beginScan();
    queue.scanOwner('timed-out', new Set(['action']));
    queue.scanOwner('waiting', new Set(['event']));
    queue.resume();
    await time.advance(3_000);
    expect(jobs()).toEqual([['timed-out', 'action', 'background'], ['waiting', 'event', 'background']]);
    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan();
    queue.request('manual', 'manual');
    queue.request('save', 'save');
    await time.advance(10 * spacing);
    expect(jobs().slice(2)).toEqual([['manual', 'bindings', 'manual'], ['save', 'bindings', 'save']]);
    expect(starts.slice(2).map(({ at }) => at)).toEqual([3_000 + spacing, 3_000 + 2 * spacing]);
    expect(starts[1]!.signal.aborted).toBe(false);
    expect(time.timers).toBe(0);

    backgroundAdmission.finish(true);
    await time.advance(0);
    expect(jobs()[4]).toEqual(['next', 'event', 'background']);
  });

  it('wakes queued targets when the fair offscreen turn after a scan stalls on admission', async () => {
    const cancelled = deferred();
    const admission = deferred();
    const { queue, time, starts, jobs } = harness(({ key, priority }) => {
      if (key === 'saved' && priority === 'background') return cancelled.promise;
      if (key === 'offscreen') return admission.promise;
      return Promise.resolve(true);
    }, key => key !== 'offscreen');
    const owners = ownerMap([
      ['offscreen', 'event'], ['visible-1', 'action', 'event'], ['visible-2', 'action'], ['saved', 'event'], ['clicked']
    ]);
    queue.beginScan();
    for (const [key, kinds] of owners) queue.scanOwner(key, kinds);
    queue.resume();
    await time.advance(3 * spacing);
    expect(starts.map(({ key }) => key)).toEqual(['visible-1', 'visible-1', 'visible-2', 'saved']);
    queue.scanOwner('saved', new Set());
    expect(starts[3]!.signal.aborted).toBe(true);
    cancelled.finish(false); // Logical cancellation leaves the physical background lease held.
    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan();
    queue.request('saved', 'save');
    queue.request('clicked', 'manual');
    await time.advance(10 * spacing);
    expect(jobs().slice(4)).toEqual([
      ['offscreen', 'event', 'background'], ['saved', 'bindings', 'save'], ['saved', 'event', 'save'],
      ['clicked', 'bindings', 'manual']
    ]);
    expect(starts.slice(4).map(({ at }) => at)).toEqual([4 * spacing, 5 * spacing, 6 * spacing, 7 * spacing]);
    expect(time.maxTimers).toBe(1);
    expect(time.timers).toBe(0);
  });

  it('wakes a deferred intent at its deadline while rolling work is still pending', async () => {
    const rolling = deferred();
    let attempts = 0;
    const { queue, time, starts } = harness(({ key }) => key === 'rolling' ? rolling.promise
      : Promise.resolve(++attempts === 1 ? 'deferred' : true));
    queue.setOwners(ownerMap([['saved'], ['rolling']]));
    queue.request('saved', 'save');
    queue.resume();
    await time.advance(5_000);
    expect(starts.map(({ key, at }) => [key, at])).toEqual([['saved', 0], ['rolling', spacing], ['saved', 5_000]]);
    expect(time.maxTimers).toBe(1);
  });

  it('aborts handed-off status before dispatching a same-slot save intent queued before the scan', async () => {
    const status = deferred();
    const { queue, time, starts, jobs } = harness(({ priority }) => priority === 'background' ? status.promise : Promise.resolve(true));
    const owners = ownerMap([['saved', 'action']]);
    queue.setOwners(owners);
    queue.request('saved', 'save');
    queue.resume();
    await time.advance(0);
    expect(jobs()).toEqual([['saved', 'bindings', 'save']]);

    queue.beginScan();
    queue.scanOwner('saved', new Set(['action']));
    queue.resume();
    await time.advance(spacing);
    expect(starts[1]).toMatchObject({ key: 'saved', kind: 'action', priority: 'background' });
    queue.setOwners(owners);
    queue.seedChecks(owners.keys());
    queue.endScan();
    await time.advance(spacing - 1);
    expect(starts[1]!.signal.aborted).toBe(false);
    await time.advance(1);
    expect(starts[1]!.signal.aborted).toBe(true);
    expect(starts[2]).toMatchObject({ key: 'saved', kind: 'action', priority: 'save', at: 2 * spacing });
    status.finish(false);
    await time.advance(spacing);
    expect(starts).toHaveLength(3);
  });

  it('cancels in-flight scan status removed from the authoritative handoff snapshot', async () => {
    const stale = deferred();
    const { queue, time, starts, jobs } = harness(({ kind }) => kind === 'event' ? stale.promise : Promise.resolve(true));
    queue.beginScan();
    queue.scanOwner('accepted', new Set(['event']));
    queue.resume();
    await time.advance(0);
    queue.setOwners(ownerMap([['accepted', 'action']]));
    queue.seedChecks(['accepted']);
    queue.endScan();
    expect(starts[0]!.signal.aborted).toBe(true);
    await time.advance(2 * spacing);
    expect(starts).toHaveLength(1);
    stale.finish(true);
    await time.advance(0);
    expect(jobs()).toEqual([['accepted', 'event', 'background'], ['accepted', 'action', 'background']]);
  });

  it.each([false, true])('cancels stale scan status on revocation (reset: %s) without releasing its lane early', async (reset) => {
    const stale = deferred();
    let attempts = 0;
    const { queue, time, jobs, starts } = harness(() => ++attempts === 1 ? stale.promise : Promise.resolve(true));
    const actions = new Set<RefreshStatusKind>(['action']);
    queue.beginScan();
    queue.scanOwner('A', actions);
    queue.resume();
    await time.advance(0);
    queue.scanOwner('A', reset ? actions : new Set(), reset);
    expect(starts[0]!.signal.aborted).toBe(true);
    await time.advance(10 * spacing);
    expect(starts).toHaveLength(1);
    stale.finish(true);
    await time.advance(0);
    if (!reset) {
      expect(starts).toHaveLength(1);
      queue.scanOwner('A', actions);
      await time.advance(0);
    }
    expect(jobs()).toEqual([['A', 'action', 'background'], ['A', 'action', 'background']]);
    queue.scanOwner('A', actions, true);
    await time.advance(spacing);
    expect(starts[2]).toMatchObject({ key: 'A', kind: 'action', at: 11 * spacing });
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

  it('samples the viewport once per eligible owner at each dispatch and reprioritizes on viewport changes', async () => {
    let visible = new Set(['B']);
    const samples: string[] = [];
    const { queue, time, jobs, starts } = harness(async () => true, (key) => {
      samples.push(key);
      return visible.has(key);
    });
    queue.setOwners(ownerMap([['A', 'action'], ['B', 'event']]));
    queue.resume();
    await time.advance(0);
    expect(jobs()).toEqual([['B', 'bindings', 'background']]);
    expect(samples).toEqual(['A', 'B']);

    visible = new Set(['A']);
    await time.advance(spacing);
    expect(jobs()).toEqual([['B', 'bindings', 'background'], ['A', 'bindings', 'background']]);
    expect(samples).toEqual(['A', 'B', 'A', 'B']);
    expect(starts.every(({ priority }) => priority === 'background')).toBe(true);
    expect(starts[1]!.at - starts[0]!.at).toBe(spacing);
  });

  it('finishes a rolling comparison before preferring a newly visible owner', async () => {
    let visible = 'comparison';
    let comparisonAttempts = 0;
    const { queue, time, jobs, starts } = harness(async ({ key }) =>
      key === 'comparison' && comparisonAttempts++ === 0 ? 'continue' : true, (key) => key === visible);
    queue.setOwners(ownerMap([['ordinary'], ['comparison'], ['newly-visible']]));
    queue.resume();
    await time.advance(0);
    expect(jobs()).toEqual([['comparison', 'bindings', 'background']]);

    visible = 'newly-visible';
    await time.advance(2 * spacing);
    expect(jobs()).toEqual([
      ['comparison', 'bindings', 'background'],
      ['comparison', 'bindings', 'background'],
      ['newly-visible', 'bindings', 'background']
    ]);
    expect(starts.map(({ at }) => at)).toEqual([0, spacing, 2 * spacing]);
  });

  it('keeps visible rolling work below targeted, discovery, and inspector work', async () => {
    const { queue, time, jobs } = harness(async () => true, (key) => key === 'visible');
    queue.setOwners(ownerMap([['visible'], ['inspected'], ['dirty']]));
    queue.inspect('inspected');
    queue.request('dirty', 'manual');
    queue.resume();
    await time.advance(3 * spacing);
    expect(jobs().slice(0, 3)).toEqual([
      ['dirty', 'bindings', 'manual'],
      ['inspected', 'bindings', 'inspector'],
      ['visible', 'bindings', 'background']
    ]);

    // At the inventory deadline, discovery remains ahead of visible owners.
    await time.advance(60_000);
    expect(jobs()[3]).toEqual(['', 'local', 'background']);
  });

  it('continues dispatching offscreen ordinary work while visible owners are preferred', async () => {
    const visibleOwners = Array.from({ length: 40 }, (_, index) => `visible-${index}`);
    const { queue, time, jobs } = harness(async () => true, (key) => visibleOwners.includes(key));
    queue.setOwners(ownerMap([['offscreen'], ...visibleOwners.map((key): [string] => [key])]));
    queue.resume();
    await time.advance(5 * spacing);
    expect(jobs().slice(0, 5).map(([key]) => key)).toEqual([
      'visible-0', 'visible-1', 'visible-2', 'visible-3', 'offscreen'
    ]);
  });

  it('prefers a visible status slot when its owner has due rolling work', async () => {
    const samples: string[] = [];
    const { queue, time, jobs } = harness(async () => true, (key) => {
      samples.push(key);
      return key === 'visible';
    });
    queue.setOwners(ownerMap([['offscreen'], ['visible', 'action', 'event']]));
    queue.resume();
    await time.advance(0);
    expect(jobs()).toEqual([['visible', 'bindings', 'background']]);
    await time.advance(spacing);
    expect(jobs()[1]).toEqual(['visible', 'action', 'background']);
    expect(samples).toEqual(['offscreen', 'visible', 'offscreen', 'visible']);
  });

  it('preserves completion-order fairness for visible and offscreen jobs in one cooldown cohort', async () => {
    const attempts = new Map<string, number>();
    let preferVisible = false;
    const { queue, time, starts } = harness(async ({ key }) => {
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      if (key === 'visible' && attempt === 2) preferVisible = true;
      return attempt === 1 ? true : 'deferred';
    }, (key) => preferVisible && key === 'visible', () => 120_000);
    queue.setOwners(ownerMap([['offscreen'], ['visible']]));
    queue.resume();
    await time.advance(125_000);
    expect(starts.find(({ key, at }) => at >= 120_000 && (key === 'offscreen' || key === 'visible')))
      .toMatchObject({ key: 'offscreen' });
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

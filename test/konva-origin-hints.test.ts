import { describe, expect, it, vi } from 'vitest';
import { createOriginHints, originReachableMs, originUnreachableMs } from '../src/experiments/konva-canvas/origin-hints';

const https = 'https://route.test';

describe('session origin hints', () => {
  it('coalesces concurrent owners by canonical origin and expires positive and negative hints', async () => {
    let now = 0;
    const hints = createOriginHints(() => now);
    const physical = vi.fn(async () => true);
    const a = hints.startProbe(`${https}:443`, physical);
    const b = hints.startProbe('https://ROUTE.test/', physical);
    expect(a).toEqual(b);
    expect(a.state).toBe('in-flight');
    if (a.state !== 'in-flight') throw new Error('Expected an active probe');
    await expect(a.promise).resolves.toBe(true);
    expect(physical).toHaveBeenCalledTimes(1);
    now = originReachableMs - 1;
    expect(hints.startProbe(https, physical)).toMatchObject({ state: 'reachable', source: 'probe' });
    expect(hints.get('http://route.test')).toEqual({ state: 'unknown' });
    expect(hints.get(`${https}:8080`)).toEqual({ state: 'unknown' });
    now += 1;
    const negative = hints.startProbe(https, async () => false);
    if (negative.state !== 'in-flight') throw new Error('Expected a new probe');
    await expect(negative.promise).resolves.toBe(false);
    expect(hints.startProbe(https, physical)).toMatchObject({ state: 'unreachable', expiresAt: now + originUnreachableMs });
    now += originUnreachableMs;
    expect(hints.get(https)).toEqual({ state: 'unknown' });
  });

  it('prefers a real GET over a negative probe, including a later negative settlement', async () => {
    const hints = createOriginHints(() => 0);
    let settle!: (reachable: boolean) => void;
    const physical = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    const active = hints.startProbe(https, physical);
    await Promise.resolve();
    hints.recordGetSuccess(https);
    settle(false);
    if (active.state !== 'in-flight') throw new Error('Expected an active probe');
    await active.promise;
    expect(hints.startProbe(https, physical)).toMatchObject({ state: 'reachable', source: 'get' });
    expect(physical).toHaveBeenCalledTimes(1);
  });

  it('withdraws and invalidates hints without freeing an aborted physical slot early', async () => {
    const hints = createOriginHints(() => 0);
    let settle!: (reachable: boolean) => void, probeSignal: AbortSignal | undefined;
    const physical = vi.fn((signal: AbortSignal) => {
      probeSignal = signal;
      return new Promise<boolean>((resolve) => { settle = resolve; });
    });
    const active = hints.startProbe(https, physical);
    if (active.state !== 'in-flight') throw new Error('Expected an active probe');
    await Promise.resolve();
    hints.recordGetSuccess('http://[2001:db8::1]:80');
    hints.retainAdvertisedOrigins(new Set(['http://[2001:db8::1]']));
    expect(probeSignal?.aborted).toBe(true);
    const drained = hints.startProbe(https, physical);
    expect(drained).toEqual({ state: 'draining', promise: active.promise });
    expect(hints.get('http://[2001:db8::1]')).toMatchObject({ state: 'reachable' });
    hints.invalidate();
    settle(true);
    await expect(active.promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(hints.get(https)).toEqual({ state: 'unknown' });
    expect(hints.get('http://[2001:db8::1]')).toEqual({ state: 'unknown' });
    expect(physical).toHaveBeenCalledTimes(1);
    hints.dispose();
    expect(hints.startProbe(https, physical)).toEqual({ state: 'unavailable' });
    expect(physical).toHaveBeenCalledTimes(1);
  });

  it('does not cache aborted or exceptional completions, or accept route URLs as origins', async () => {
    const hints = createOriginHints();
    const start = vi.fn(async () => { throw new Error('revoked'); });
    expect(hints.startProbe(`${https}/nodes/Alpha/`, start)).toEqual({ state: 'unavailable' });
    const operation = hints.startProbe(https, start);
    if (operation.state !== 'in-flight') throw new Error('Expected an active probe');
    await expect(operation.promise).rejects.toThrow('revoked');
    expect(hints.get(https)).toEqual({ state: 'unknown' });
  });
});

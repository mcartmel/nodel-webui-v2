import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPageEnrichmentLimiter } from '../src/experiments/konva-canvas/enrichment-limiter';
import { startFullRefresh } from '../src/experiments/konva-canvas/full-refresh';
import { buildLocalGraph, localGraphBindingId, localGraphNodeId, localNodeKey } from '../src/experiments/konva-canvas/local-graph';
import { reconcileOwner } from '../src/experiments/konva-canvas/owner-reconciliation';
import { rememberedOwnerEvidence } from '../src/experiments/konva-canvas/remembered-map-evidence';

const page = 'https://page.test';
const peer = 'https://peer.test';
const moved = 'https://moved.test';
const empty = { actions: {}, events: {} };
const inventory = (...names: string[]) => ({ nodes: Object.fromEntries(names.map(name => [name, { name }])) });
const ad = (node: string, host = peer) => ({ node, address: `${host}/nodes/${node}/` });
const nodeId = (name: string) => localGraphNodeId(localNodeKey(name));
const historical = localNodeKey('Historical');
const action = { node: 'Alpha', action: 'Go' };

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture(handler: typeof fetch) {
  const fetcher = vi.fn(handler);
  const win = { location: new URL(page), fetch: fetcher, setTimeout, clearTimeout,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: clearTimeout } as unknown as Window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('fetch', fetcher);
  function start(signal = new AbortController().signal) {
    const deliver = vi.fn<Parameters<typeof startFullRefresh>[2]>((graph, batch, evidence) => {
      // Check at delivery time, not after later batches mutate the fresh graph.
      for (const row of batch.localSnapshot?.owners ?? []) expect(graph.nodes.get(nodeId(row.name))?.origin).toBe('local');
      for (const { owner } of batch.discoveries) expect(evidence.eligibility(owner.key)).toBe('present');
    });
    const run = startFullRefresh(win, signal, deliver);
    const last = () => deliver.mock.lastCall!;
    const results = () => deliver.mock.calls.flatMap(([, batch]) => batch.results);
    return { run, deliver, last, results };
  }
  return { win, start, fetcher, urls: () => fetcher.mock.calls.map(([url]) => String(url)) };
}

describe('standalone full topology refresh', () => {
  it('passes progressive batches through one fresh graph, follows references, and never includes old membership', async () => {
    let later = false;
    const { start, urls, fetcher } = fixture(async (url, init) => {
      switch (String(url)) {
        case '/REST': return Response.json(inventory(later ? 'Beta' : 'Alpha'));
        case `${page}/REST/nodeURLs`:
          expect(init).toMatchObject({ method: 'POST', body: '{"filter":""}' });
          return Response.json(later ? [ad('Alpha', moved)] : [ad('Beta')]);
        case `${page}/REST/nodeURLsForNode`:
          expect(init).toMatchObject({ method: 'POST', body: '{"name":"Gamma"}' });
          return Response.json([ad('Gamma')]);
        case `${page}/nodes/Alpha/REST/remote`:
          return Response.json({ actions: { Call: { node: 'Gamma', action: 'Go' } }, events: {} });
        case `${page}/nodes/Beta/REST/remote`:
        case `${peer}/nodes/Beta/REST/remote`:
        case `${moved}/nodes/Alpha/REST/remote`:
        case `${peer}/nodes/Gamma/REST/remote`: return Response.json(empty);
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    });

    const first = start();
    await vi.runAllTimersAsync();
    const [firstGraph, firstFinish, firstEvidence] = first.last();
    expect(first.deliver.mock.calls.length).toBeGreaterThan(1);
    expect(first.deliver.mock.calls.every(([graph, batch, evidence]) => graph === firstGraph && evidence === firstEvidence &&
      !batch.refresh)).toBe(true);
    expect(first.deliver.mock.calls.filter(([, batch]) => batch.finish)).toHaveLength(1);
    expect(firstFinish).toMatchObject({ finish: 'complete', counts: { total: 3, read: 3, pending: 0 },
      inventory: { local: 'known', state: 'complete', coverage: 'HTTP advertisements only' } });
    expect(firstGraph.connections.size).toBe(1);
    expect(firstEvidence.eligibility(localNodeKey('Gamma'))).toBe('present');
    expect(firstEvidence.permit(historical)?.check()).toBe(true);
    expect(firstFinish.uiDestinations?.get(localNodeKey('Beta'))).toBe(`${peer}/nodes/Beta/`);

    first.run.cancel(); // Supersession is the caller's responsibility.
    expect(firstFinish.uiDestinations?.get(localNodeKey('Beta'))).toBeUndefined();
    later = true;
    const second = start();
    await vi.runAllTimersAsync();
    const [secondGraph, secondFinish, secondEvidence] = second.last();
    expect(secondGraph).not.toBe(firstGraph);
    expect(secondEvidence).not.toBe(firstEvidence);
    expect(secondFinish.counts).toMatchObject({ total: 2, read: 2 });
    expect(secondGraph.nodes.get(nodeId('Beta'))?.origin).toBe('local');
    expect(secondGraph.nodes.get(nodeId('Alpha'))?.origin).toBe('referenced');
    expect(secondGraph.nodes.has(nodeId('Gamma'))).toBe(false);
    expect(secondEvidence.permit(localNodeKey('Gamma'))?.check()).toBe(true);
    expect(secondFinish.uiDestinations?.get(localNodeKey('Alpha'))).toBe(`${moved}/nodes/Alpha/`);
    expect(secondFinish.uiDestinations?.get(localNodeKey('Beta'))).toBeUndefined();
    expect(firstGraph.nodes.has(nodeId('Gamma'))).toBe(true);
    expect(firstGraph.connections.size).toBe(1);
    expect(urls().filter(url => url === `${page}/REST/nodeURLs`)).toHaveLength(2);
    expect(urls().filter(url => url === `${page}/REST/nodeURLsForNode`)).toHaveLength(1);
    const peerRead = fetcher.mock.calls.find(([url]) => String(url) === `${peer}/nodes/Beta/REST/remote`);
    expect(peerRead?.[1]).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' });
    second.run.cancel();
  });

  it.each([
    { title: 'missing section', body: { actions: { Call: action } }, outcome: 'partial', coverage: 'partial', connections: 2 },
    { title: 'null section', body: { actions: null, events: {} }, outcome: 'partial', coverage: 'partial', connections: 0 },
    { title: 'conflicting rows', body: { actions: { Call: action, call: { ...action, action: 'Stop' } }, events: {} },
      outcome: 'partial', coverage: 'partial', connections: 0 },
    { title: 'malformed section', body: { actions: [], events: {} }, outcome: 'unsuccessful', coverage: 'failed', connections: 0, reason: 'invalid-data' },
    { title: 'malformed row', body: { actions: { Call: { node: false } }, events: {} },
      outcome: 'unsuccessful', coverage: 'failed', connections: 0, reason: 'invalid-data' },
    { title: 'unknown envelope', body: { message: 'Not configuration' },
      outcome: 'unsuccessful', coverage: 'failed', connections: 0, reason: 'prepare-failed' },
    { title: 'explicit empty maps', body: empty, outcome: 'read', coverage: 'complete', connections: 0 }
  ])('does not erase prior owner evidence without complete coverage: $title', async ({ body, outcome, coverage, connections, reason }) => {
    // Exercise both real decode paths against identical input, including local
    // inventory-backed GETs and authorised anonymous GETs to advertisements.
    const { start } = fixture(async (url) => Response.json(String(url) === '/REST' ? inventory('Alpha')
      : String(url).endsWith('/nodeURLs') ? [ad('Beta')] : body));
    const active = start();
    await vi.runAllTimersAsync();
    const [graph, batch, evidence] = active.last();
    expect(batch.finish).toBe('complete');
    expect(batch.counts).toMatchObject({ total: 2, [outcome]: 2 });
    expect(evidence.eligibility(historical)).toBe(outcome === 'read' ? 'eligible' : 'incomplete');
    expect(active.results().map(result => result.owner.name).sort()).toEqual(['Alpha', 'Beta']);
    for (const result of active.results()) {
      expect(result.outcome).toBe(outcome);
      if (reason) expect(result).toMatchObject({ reason });
      const owner = rememberedOwnerEvidence(result);
      expect(owner.coverage).toBe(coverage);
      const mounted = buildLocalGraph({ locals: [{ name: result.owner.name, readState: 'read',
        events: [{ alias: 'Listen', node: 'Prior', endpoint: 'Changed' }] }] });
      if ('source' in result && result.source === 'remote') mounted.nodes.get(result.owner.id)!.origin = 'referenced';
      const id = localGraphBindingId(result.owner.key, 'event', 'Listen');
      expect(mounted.connections.has(id)).toBe(true);
      const mutation = reconcileOwner(mounted, result);
      expect(mutation.removedConnectionIds.has(id)).toBe(outcome === 'read');
      if (outcome !== 'read') expect(mounted.connections.get(id)?.historical).toBe(true);
    }
    expect(graph.connections.size).toBe(connections);
    expect(graph.nodes.get(nodeId('Alpha'))?.bindingsRead).toBe(outcome === 'unsuccessful' ? 'unread' : outcome);
    active.run.cancel();
  });

  it('reports limited and unavailable inventories without permitting Forget', async () => {
    const { start } = fixture(async (url) => {
      if (String(url) === '/REST') return Response.json({ nodes: { Good: { name: 'Good' }, Bad: null } });
      return String(url).endsWith('/nodeURLs') ? new Response(null, { status: 503 }) : Response.json(empty);
    });
    const active = start();
    await vi.runAllTimersAsync();
    const [graph, batch, evidence] = active.last();
    expect(batch).toMatchObject({ finish: 'complete', inventory: { local: 'limited', state: 'failed' }, counts: { total: 1, read: 1 } });
    expect(graph.nodes.size).toBe(1);
    expect(evidence.eligibility(localNodeKey('Good'))).toBe('present');
    expect(evidence.permit(historical)).toBeUndefined();
    active.run.cancel();
  });

  it('pauses dispatch and delivery, resumes in place, and revokes completed permits on freeze or lifetime abort', async () => {
    const lifetime = new AbortController();
    const { start, urls } = fixture(async (url) => Response.json(String(url) === '/REST' ? inventory() : []));
    const active = start(lifetime.signal);
    active.run.freeze();
    await vi.advanceTimersByTimeAsync(100);
    expect(urls()).toEqual([]);
    expect(active.deliver).not.toHaveBeenCalled();

    active.run.resume();
    await vi.runAllTimersAsync();
    const [graph, batch, evidence] = active.last();
    expect(batch.finish).toBe('complete');
    expect(graph.nodes.size).toBe(0);
    const permit = evidence.permit(historical)!;
    expect(permit.check()).toBe(true);

    active.run.freeze();
    expect(permit.signal?.aborted).toBe(true);
    expect(evidence.permit(historical)).toBeUndefined();
    active.run.resume();
    expect(permit.check()).toBe(false);
    const renewed = evidence.permit(historical)!;
    expect(renewed.check()).toBe(true);
    lifetime.abort();
    expect(renewed.check()).toBe(false);
    expect(urls()).toEqual(['/REST', `${page}/REST/nodeURLs`]);
  });

  it('suspends one-shot inventory deadlines and publishes late inventory once on resume', async () => {
    let complete!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { complete = resolve; });
    const { start, urls, fetcher } = fixture(async (url) => {
      if (String(url) === '/REST') return held;
      return Response.json(String(url).endsWith('/nodeURLs') ? [] : empty);
    });
    const active = start();
    await vi.advanceTimersByTimeAsync(40);
    const calls = active.deliver.mock.calls.length;
    expect(urls()).toEqual(['/REST', `${page}/REST/nodeURLs`]);
    active.run.freeze();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    complete(Response.json(inventory('Alpha')));
    await vi.runAllTimersAsync();
    expect(active.deliver).toHaveBeenCalledTimes(calls);
    expect(fetcher).toHaveBeenCalledTimes(2);
    active.run.resume();
    await vi.runAllTimersAsync();
    expect(urls()).toEqual(['/REST', `${page}/REST/nodeURLs`, `${page}/nodes/Alpha/REST/remote`]);
    expect(active.deliver.mock.calls.filter(([, { localSnapshot }]) => localSnapshot)).toHaveLength(1);
    expect(active.last()[1]).toMatchObject({ finish: 'complete', counts: { total: 1, read: 1 } });
    active.run.cancel();
  });

  it('expires a held inventory only after the remaining active-time budget runs on resume', async () => {
    let finish!: (response: Response) => void;
    const held = new Promise<Response>(resolve => { finish = resolve; });
    const { start, fetcher } = fixture(async url => String(url) === '/REST' ? Response.json(inventory()) : held);
    const active = start();
    await vi.advanceTimersByTimeAsync(2_000);
    const inventorySignal = fetcher.mock.calls.find(([url]) => String(url).endsWith('/nodeURLs'))?.[1]?.signal;
    expect(inventorySignal?.aborted).toBe(false);
    active.run.freeze();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inventorySignal?.aborted).toBe(false);
    active.run.resume();
    await vi.advanceTimersByTimeAsync(900);
    expect(inventorySignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(inventorySignal?.aborted).toBe(true);
    expect(active.last()[1].inventory).toMatchObject({ state: 'failed', reason: 'timeout' });
    finish(Response.json([ad('Late')]));
    await vi.runAllTimersAsync();
    expect(active.last()[1]).toMatchObject({ finish: 'complete', counts: { total: 0 } });
    active.run.cancel();
  });

  it('requeues local reads, remote reads, and exact lookups after freeze without counting or overlapping attempts', async () => {
    const local = `${page}/nodes/LocalHeld/REST/remote`;
    const remote = `${peer}/nodes/Beta/REST/remote`;
    const lookup = `${page}/REST/nodeURLsForNode`;
    const pending = new Map<string, (response: Response) => void>();
    const heldPaths = [local, remote, lookup];
    const { win, start, urls, fetcher } = fixture(async (url) => {
      const path = String(url);
      if (heldPaths.includes(path) && !pending.has(path)) return new Promise<Response>(resolve => { pending.set(path, resolve); });
      if (path === '/REST') return Response.json(inventory('Alpha', 'LocalHeld'));
      if (path === `${page}/REST/nodeURLs`) return Response.json([ad('Beta')]);
      if (path === lookup) return Response.json([ad('Gamma')]);
      if (path === `${page}/nodes/Alpha/REST/remote`) {
        return Response.json({ actions: { Call: { node: 'Gamma', action: 'Go' } }, events: {} });
      }
      return Response.json(empty);
    });
    const active = start();
    const limiter = getPageEnrichmentLimiter(win);
    const attempts = (path: string) => urls().filter(url => url === path).length;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(heldPaths.map(attempts)).toEqual([1, 1, 1]);
    expect(limiter.active).toBe(3);
    const delivered = active.deliver.mock.calls.length;
    active.run.freeze();
    const signals = fetcher.mock.calls.filter(([url]) => heldPaths.includes(String(url))).map(([, init]) => init?.signal);
    expect(signals.every(signal => signal?.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(active.deliver).toHaveBeenCalledTimes(delivered);
    expect(limiter.active).toBe(3);

    active.run.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(heldPaths.map(attempts)).toEqual([1, 1, 1]);
    pending.get(local)!(Response.json({ actions: { Stale: { node: 'Never', action: 'Go' } }, events: {} }));
    pending.get(remote)!(new Response(null, { status: 503 }));
    pending.get(lookup)!(Response.json([ad('Gamma', moved)]));
    await vi.runAllTimersAsync();

    expect(heldPaths.map(attempts)).toEqual([2, 2, 2]);
    expect(urls()).not.toContain(`${moved}/nodes/Gamma/REST/remote`);
    expect(limiter.active).toBe(0);
    expect(active.results().every(result => result.outcome === 'read' && !result.attempts.length)).toBe(true);
    const [graph, batch] = active.last();
    expect(graph.nodes.has(nodeId('Never'))).toBe(false);
    expect(batch).toMatchObject({ finish: 'complete', counts: { total: 4, read: 4, unsuccessful: 0 } });
    active.run.cancel();
  });

  it('shares the page budget and ignores a late response even when fetch did not honor cancellation', async () => {
    let complete!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { complete = resolve; });
    const { win, start, fetcher, urls } = fixture(async (url) => String(url) === '/REST' ? held : Response.json([]));
    const limiter = getPageEnrichmentLimiter(win);
    const slots = Array.from({ length: 4 }, () => limiter.tryStart()!);
    const active = start();
    await vi.advanceTimersByTimeAsync(50);
    expect(urls()).toEqual([]);
    for (const release of slots) release();
    await vi.advanceTimersByTimeAsync(500);
    expect(urls()).toEqual(['/REST', `${page}/REST/nodeURLs`]);
    const count = active.deliver.mock.calls.length;
    expect(active.last()[1].finish).toBeUndefined();
    active.run.cancel();
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(limiter.active).toBe(1);
    complete(Response.json(inventory('Late')));
    await vi.runAllTimersAsync();
    expect(limiter.active).toBe(0);
    expect(active.deliver).toHaveBeenCalledTimes(count);
    expect(active.last()[0].nodes.has(nodeId('Late'))).toBe(false);
    const closed = start(AbortSignal.abort());
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(closed.deliver).not.toHaveBeenCalled();
  });
});

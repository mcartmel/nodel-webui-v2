import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { captureBindingInvalidation } from '../src/data/binding-invalidation';
import { declaredBindings } from '../src/experiments/konva-canvas/declared-bindings';
import { getPageEnrichmentLimiter } from '../src/experiments/konva-canvas/enrichment-limiter';
import { maxEnrichmentOwners } from '../src/experiments/konva-canvas/enrichment-transport';
import { applyUnmountedRefresh } from '../src/experiments/konva-canvas/local-enrichment-projection';
import { buildLocalGraph, localGraphBindingId, localGraphExactAssignment, localGraphNodeId, localNodeKey, prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';
import { readLocalInventory, type LocalSnapshot } from '../src/experiments/konva-canvas/local-snapshot';
import { OwnerHealth } from '../src/experiments/konva-canvas/owner-health';
import { resultKey } from '../src/experiments/konva-canvas/owner-reconciliation';
import { startRememberedLocalPreview, type RememberedPreviewRenderer } from '../src/experiments/konva-canvas/preview-coordinator';
import { REFRESH_REQUEST_SPACING_MS } from '../src/experiments/konva-canvas/refresh-queue';
import { RefreshTransport } from '../src/experiments/konva-canvas/refresh-transport';
import { RememberedScanEvidence, startRememberedScanStream } from '../src/experiments/konva-canvas/remembered-map-evidence';
import { lastKnownAt, RememberedProjection } from '../src/experiments/konva-canvas/remembered-projection';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import * as presenceStore from '../src/experiments/konva-canvas/remembered-presence-store';
import { startRemoteEnrichment } from '../src/experiments/konva-canvas/remote-enrichment';
import { TopologyRefresh } from '../src/experiments/konva-canvas/topology-refresh';

type Output = ConstructorParameters<typeof TopologyRefresh>[4];
type Batch = Parameters<Output['publish']>[0];
const origin = 'https://topology.test';
const startTime = Date.UTC(2026, 11, 20);
const ownerKey = localNodeKey('Owner');
const key = localNodeKey;
const atRest = { actions: {}, events: {} };
const bindings = (name: string, endpoint: string): NodelRemoteBindings => ({
  actions: { Link: { node: name, action: endpoint } }, events: {}
});
const snapshot = (...names: string[]): LocalSnapshot => ({
  inventory: { state: 'complete', discardedRows: 0 },
  owners: names.map(name => ({ name, key: key(name).slice('simple:'.length), localPathName: name, status: 'unread', reason: 'unfinished' }))
});
const inventory = (...names: string[]) => Response.json({ nodes: Object.fromEntries(names.map(name => [name, { name }])) });
const advance = vi.advanceTimersByTimeAsync;

function read(name: string, value: NodelRemoteBindings = atRest) {
  const owner = { name, key: key(name), id: localGraphNodeId(key(name)) };
  return { owner, source: 'local' as const, lookupState: 'pending' as const, issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner, value) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let session: TopologyRefresh | undefined;
beforeEach(() => vi.useFakeTimers({ now: startTime, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }));
afterEach(() => {
  session?.dispose();
  session = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function harness({ remember = false, health = false, background = false, savePath = 'Owner', inView = () => false,
  fetch = async () => { throw new Error('Unexpected fetch'); } }: {
    remember?: boolean; health?: boolean; background?: boolean; savePath?: string; fetch?: typeof globalThis.fetch; inView?: Output['inView'];
  } = {}) {
  let active = true;
  let leased = false;
  const pending: Parameters<Output['publish']>[] = [];
  const applied = vi.fn<(batch: Batch) => void>();
  const drain = () => {
    while (active && !leased && pending.length) {
      const [batch, current, done] = pending.shift()!;
      // Match the renderer: a rejected deferred entry does not run `done`.
      if (current()) { applied(batch); done(); }
    }
  };
  const fetcher = vi.fn(fetch);
  const href = `${origin}/nodes/${savePath}/`;
  const win = Object.assign(new EventTarget(), {
    origin, location: new URL(href), document: { baseURI: href }, crypto: globalThis.crypto, CustomEvent,
    fetch: fetcher, setTimeout, clearTimeout, setInterval, clearInterval, performance,
    localStorage: { getItem: () => background ? null : 'off' },
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: clearTimeout
  }) as unknown as Window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('fetch', fetcher);
  const publish = vi.fn<Output['publish']>((...entry) => {
    if (!active || !entry[1]()) return;
    pending.push(entry);
    drain();
  });
  const summary = vi.fn<Output['summary']>();
  const addresses = vi.fn<Output['addresses']>();
  const refresh = session = new TopologyRefresh(win, '/topology-canvas.html', remember, health,
    { active: () => active, inView, publish, summary, addresses });
  const changed = vi.fn<Parameters<TopologyRefresh['subscribe']>[0]>();
  refresh.subscribe(changed);
  const batch = (fields: Partial<Batch> = {}): Batch => ({
    results: [], discoveries: [], paused: false,
    inventory: { coverage: 'HTTP advertisements only', state: 'complete', local: 'unknown', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
    counts: { total: 0, read: 0, pending: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0,
      invalid: 0, lookupFailed: 0, noRoute: 0 }, ...fields
  });
  function progress(results: Batch['results'], localSnapshot = snapshot(...results.map(result => result.owner.name)),
    state: Batch['inventory']['state'] = 'complete', finished = false) {
    const base = batch();
    refresh.initial({ ...base, results, localSnapshot, ...(finished ? { finish: 'complete' as const } : {}),
      inventory: { ...base.inventory, state, local: 'known' }, counts: { ...base.counts, total: results.length, read: results.length } });
  }
  function start(results: Batch['results'], localSnapshot?: LocalSnapshot, state?: Batch['inventory']['state']) {
    progress(results, localSnapshot, state, true);
    refresh.started();
  }
  return { refresh, fetcher, publish, applied, summary, addresses, changed, start, progress, batch,
    owner: (name = 'Owner') => refresh.owners.get(key(name)),
    save: () => captureBindingInvalidation(win)!(),
    holdLayout: () => { leased = true; },
    releaseLayout: () => { leased = false; drain(); },
    freeze: () => { active = false; refresh.suspend(); },
    resume: () => { active = true; refresh.resume(); drain(); } };
}

function endpoints(batches: readonly Batch[], name: string) {
  return batches.flatMap(({ results }) => results.flatMap(result => result.owner.name !== name || !('prepared' in result) ? [] :
    [...result.prepared.connections.values()].map(row => localGraphExactAssignment(row)?.endpoint)));
}

describe('saved removal scan evidence', () => {
  const saved = key('Remembered');

  it('requires an applied startup terminal batch and keeps strict empty-scan proof separate', () => {
    const page = harness();
    const { refresh } = page;
    const { scan } = refresh;
    const before = scan.guard();
    refresh.remember(saved, 'Remembered');
    const tracker = new RememberedScanEvidence();
    refresh.track(tracker);
    page.progress([]);
    refresh.started();
    expect(scan.decision(saved)).toBe('waiting');
    expect(before.signal.aborted).toBe(true);

    const final = page.batch({ finish: 'complete', inventory: { ...page.batch().inventory, local: 'known' }, localSnapshot: snapshot() });
    const cursor = startRememberedScanStream();
    tracker.update(buildLocalGraph({ locals: [] }), final, cursor());
    refresh.initial(final);
    expect(scan.eligibility(saved)).toBe('eligible');
    expect(scan.decision(saved)).toBe('waiting');
    refresh.started();
    expect(scan.decision(saved)).toBe('confirmed');
    expect(scan.permit(saved)?.check()).toBe(true);
    expect(page.changed.mock.calls.some(([keys]) => keys.has(saved))).toBe(true);

    const reviewed = scan.guard();
    const abort = vi.fn();
    reviewed.signal.addEventListener('abort', abort);
    page.freeze();
    expect(abort).toHaveBeenCalledOnce();
    expect(scan.decision(saved)).toBe('waiting');
    page.resume();
    expect(scan.decision(saved)).toBe('confirmed');
    expect(reviewed.check()).toBe(false);
    const next = scan.guard();
    expect(next.check()).toBe(true);
    refresh.dispose();
    expect(next.signal.aborted).toBe(true);
  });

  it.each([
    ['unknown', 'complete'], ['known', 'failed'], ['limited', 'failed'], ['unknown', 'limited']
  ] as const)('permits unconfirmed removal with usable settled inventories (%s, %s)', (local, state) => {
    const page = harness();
    const base = page.batch();
    const localSnapshot = local === 'unknown' ? {} : { localSnapshot: {
      owners: [], inventory: { state: local === 'known' ? 'complete' as const : 'limited' as const, discardedRows: 0 }
    } };
    page.refresh.initial({ ...base, ...localSnapshot, finish: 'complete', inventory: { ...base.inventory, local, state } });
    page.refresh.started();
    const { scan } = page.refresh;
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
    expect(scan.eligibility(saved)).toBe('incomplete');
    expect(scan.permit(saved)).toBeUndefined();
  });

  it('protects ambiguous local identities, blocked advertisements and configured references without a route', () => {
    const page = harness();
    const local = snapshot('Owner', 'Shared', 'SHARED');
    const advertised = { name: 'Advertised', key: key('Advertised'), id: localGraphNodeId(key('Advertised')) };
    const base = page.batch();
    page.refresh.initial({ ...base, finish: 'complete', localSnapshot: local,
      results: [read('Owner', bindings('No Route', 'Go'))], discoveries: [{ owner: advertised, lookupState: 'blocked' }],
      inventory: { ...base.inventory, state: 'limited', rows: 2, discardedRows: 1, advertised: 1 } });
    page.refresh.started();
    const { scan } = page.refresh;
    for (const name of ['Owner', 'Shared', 'Advertised', 'No Route']) expect(scan.decision(key(name))).toBe('current');
    expect(scan.decision(saved)).toBe('unconfirmed');
  });

  it('protects a dual-list outage, then notifies saved keys after a retry with only a valid empty HTTP list', async () => {
    let httpWorks = false;
    const page = harness({ fetch: async url => String(url).endsWith('/nodeURLs') && httpWorks
      ? Response.json([]) : new Response(null, { status: 503 }) });
    const base = page.batch();
    page.refresh.initial({ ...base, finish: 'complete', inventory: { ...base.inventory, state: 'failed' } });
    page.refresh.remember(saved, 'Remembered');
    page.refresh.started();
    const { scan } = page.refresh;
    expect(scan.decision(saved)).toBe('outage');
    expect(scan.guard().signal.aborted).toBe(true);
    httpWorks = true;
    page.changed.mockClear();
    page.refresh.refresh(saved);
    expect(scan.decision(saved)).toBe('waiting');
    await advance(2_000);
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
    expect(page.changed.mock.calls.some(([keys]) => keys.has(saved))).toBe(true);
  });

  it('never settles a completed-but-unpublished full pass or its cancelled publication', async () => {
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory() : Response.json([]) });
    page.start([]);
    const { scan } = page.refresh;
    const reviewed = scan.guard();
    page.holdLayout();
    page.refresh.refresh();
    expect(reviewed.signal.aborted).toBe(true);
    await advance(500);
    expect(page.publish.mock.calls.some(([batch]) => batch.finish)).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    page.refresh.offline();
    page.releaseLayout();
    expect(page.applied).not.toHaveBeenCalled();
    expect(scan.decision(saved)).toBe('waiting');

    page.holdLayout();
    page.resume();
    await advance(2_500);
    expect(scan.decision(saved)).toBe('waiting');
    page.releaseLayout();
    expect(scan.decision(saved)).toBe('confirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('waits for actual renderer publication of a replacement startup terminal patch', async () => {
    const pendingOld = deferred<Response>();
    let locals = 0;
    const page = harness({ fetch: async url => String(url) === '/REST'
      ? ++locals === 1 ? inventory('Old') : inventory()
      : String(url).endsWith('/nodeURLs') ? Response.json([]) : pendingOld.promise });
    const { refresh } = page;
    const run = startRememberedLocalPreview({ releaseReason: 'show-now', release() {}, onRelease: () => () => {} }, {
      awaitStartupReplacement: true,
      progress(_graph, update) { if (update.uiDestinations) refresh.initial(update); },
      painted() {}, settled: () => refresh.started(), failed: () => { throw new Error('Preview failed'); }
    }, { addresses: refresh.addressSession, readCache: () => Promise.resolve(undefined) });
    const callbacks: Array<() => void> = [];
    let model: Parameters<RememberedPreviewRenderer['mountLive']>[0] | undefined;
    try {
      refresh.track(run.scan);
      run.attach({
        connected: () => false,
        mountLive(graph, drawn) { model = graph; drawn(); return true; },
        mountCached: () => false,
        catchUp() {}, addHistory() {},
        patch(batch, options) {
          const apply = () => {
            if (!model || options?.isCurrent() === false) return;
            applyUnmountedRefresh(model, batch);
            options?.applied?.();
          };
          if (batch.refresh) callbacks.push(apply);
          else apply();
        }
      });
      await advance(150);
      expect(run.mounted).toBe(true);
      expect(run.offline()).toBe(true);
      refresh.offline();
      pendingOld.resolve(Response.json(atRest));
      run.resume();
      refresh.resume();
      await advance(1_000);
      expect(callbacks.length).toBeGreaterThan(0);
      expect(refresh.scan.decision(saved)).toBe('waiting');
      for (const publish of callbacks) publish();
      expect(refresh.scan.guard().check()).toBe(true);
    } finally { run.cancel(); }
  });

  it('invalidates a review before a rolling binding patch applies, then protects the configured target', async () => {
    const readOwner = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner', bindings('Remembered', 'Go')));
    const page = harness();
    page.start([read('Owner')]);
    page.refresh.remember(saved, 'Remembered');
    const { scan } = page.refresh;
    const reviewed = scan.guard();
    const transactionAbort = vi.fn();
    reviewed.signal.addEventListener('abort', transactionAbort, { once: true });
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(100);
    expect(readOwner).toHaveBeenCalledOnce();
    expect(transactionAbort).toHaveBeenCalledOnce();
    expect(reviewed.check()).toBe(false);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.protected(saved)).toBe(true);
    page.changed.mockClear();
    page.releaseLayout();
    await advance(0);
    expect(scan.decision(saved)).toBe('current');
    expect(page.changed.mock.calls.some(([keys]) => keys.has(saved))).toBe(true);
  });

  it('ignores an unrelated failed binding publication for an already unconfirmed saved key', async () => {
    const failed = { ...read('Owner').owner };
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue({ owner: failed, outcome: 'unsuccessful', source: 'local',
      reason: 'transport', lookupState: 'pending', issues: [], attempts: ['transport'] });
    const page = harness();
    page.start([read('Owner')]);
    const { scan } = page.refresh;
    const review = scan.guard();
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(100);
    expect(page.publish).toHaveBeenCalledOnce();
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(review.check()).toBe(true);
    page.releaseLayout();
    await advance(0);
    expect(review.check()).toBe(true);
  });

  it('does not apply a rolling reference publication cancelled by a newer full scan', async () => {
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner', bindings('Remembered', 'Go')));
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory() : Response.json([]) });
    page.start([read('Owner')]);
    page.refresh.remember(saved, 'Remembered');
    const { scan } = page.refresh;
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(100);
    expect(scan.decision(saved)).toBe('waiting');
    page.refresh.refresh();
    await advance(500);
    page.releaseLayout();
    expect(page.applied.mock.calls.some(([batch]) => batch.results.some(result => result.owner.key === ownerKey))).toBe(false);
    expect(scan.decision(saved)).toBe('confirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('revokes on a changed rolling inventory and waits for its local promotion to apply', async () => {
    const poll = vi.spyOn(RefreshTransport.prototype, 'inventory').mockResolvedValue(snapshot('Remembered'));
    const page = harness({ background: true });
    page.start([]);
    page.refresh.remember(saved, 'Remembered');
    const { scan } = page.refresh;
    const reviewed = scan.guard();
    page.holdLayout();
    await advance(60_100);
    expect(poll).toHaveBeenCalled();
    expect(reviewed.signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    page.releaseLayout();
    expect(scan.decision(saved)).toBe('current');
  });

  it('keeps a guard through routine health samples and identical inventory', async () => {
    const currentBindings = bindings('Owner', 'Go');
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner', currentBindings));
    let healthSequence = 0;
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockImplementation(async () => ({
      Link: { name: 'Link', node: 'Owner', action: 'Go', bindingState: 'Wired', bindingStateSeqNum: ++healthSequence }
    }));
    vi.spyOn(RefreshTransport.prototype, 'inventory').mockResolvedValue(snapshot('Owner'));
    const page = harness({ background: true, health: true });
    page.start([read('Owner', currentBindings)]);
    const reviewed = page.refresh.scan.guard();
    await advance(68_000);
    expect(status.mock.calls.length).toBeGreaterThan(1);
    expect(reviewed.signal.aborted).toBe(false);
    expect(reviewed.check()).toBe(true);
  });

  it('revokes both permits on save and blocks fresh review until the new reference applies with background off', async () => {
    const pending = deferred<ReturnType<typeof read>>();
    const reread = vi.spyOn(RefreshTransport.prototype, 'read').mockReturnValue(pending.promise);
    const page = harness();
    const { refresh } = page;
    const { scan } = refresh;
    const tracker = new RememberedScanEvidence();
    refresh.track(tracker);
    const initial = read('Owner');
    const base = page.batch();
    const final = page.batch({ finish: 'complete', results: [initial], localSnapshot: snapshot('Owner'),
      inventory: { ...base.inventory, local: 'known' }, counts: { ...base.counts, total: 1, read: 1 } });
    tracker.update(initial.prepared, final, startRememberedScanStream()());
    refresh.initial(final);
    refresh.started();
    refresh.remember(saved, 'Remembered');
    const strict = scan.permit(saved);
    expect(strict?.check()).toBe(true);
    const review = scan.guard();
    page.changed.mockClear();
    page.save();
    expect(review.signal.aborted).toBe(true);
    expect(strict?.signal?.aborted).toBe(true);
    expect(scan.guard().signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    expect(page.changed.mock.calls.some(([keys]) => keys.has(saved))).toBe(true);
    page.holdLayout();
    await advance(100);
    expect(reread).toHaveBeenCalledOnce();
    expect(scan.protected(saved)).toBe(false);
    pending.resolve(read('Owner', bindings('Remembered', 'Go')));
    await advance(0);
    expect(scan.protected(saved)).toBe(true);
    expect(scan.guard().check()).toBe(false);
    page.releaseLayout();
    await advance(0);
    expect(scan.decision(saved)).toBe('current');
    expect(scan.guard().check()).toBe(true);
  });

  it('does not release a pending save when suspension aborts the read at publication admission', async () => {
    const reread = vi.spyOn(RefreshTransport.prototype, 'read')
      .mockResolvedValueOnce(read('Owner', bindings('Remembered', 'Interrupted')))
      .mockResolvedValue(read('Owner'));
    const page = harness();
    page.start([read('Owner')]);
    page.refresh.remember(saved, 'Remembered');
    const { scan } = page.refresh;
    const off = page.refresh.subscribe(keys => {
      if (keys.has(saved) && scan.protected(saved)) { off(); page.freeze(); }
    });
    page.save();
    await advance(100);
    expect(reread.mock.calls[0]?.[1].aborted).toBe(true);
    expect(page.publish).not.toHaveBeenCalled();
    expect(scan.protected(saved)).toBe(false);
    page.resume();
    expect(scan.guard().check()).toBe(false);
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    expect(reread).toHaveBeenCalledTimes(2);
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('reopens unconfirmed review after the post-save read fails on an incomplete startup overlay', async () => {
    const failed = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue({ owner: read('Owner').owner,
      outcome: 'unsuccessful', source: 'local', reason: 'transport', lookupState: 'pending', issues: [], attempts: ['transport'] });
    const page = harness({ remember: true });
    page.refresh.remember(saved, 'Remembered');
    page.start([], snapshot('Owner'), 'failed');
    const { scan } = page.refresh;
    expect(scan.decision(saved)).toBe('unconfirmed');
    const review = scan.guard();
    page.holdLayout();
    page.save();
    expect(review.signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    await advance(100);
    expect(failed).toHaveBeenCalledOnce();
    expect(page.applied).not.toHaveBeenCalled();
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
    page.releaseLayout();
  });

  it.each([true, false])('settles an older pending save with an applied full pass (owner withdrawn: %s)', async withdrawn => {
    const reread = vi.spyOn(RefreshTransport.prototype, 'read');
    const page = harness({ fetch: async url => String(url) === '/REST'
      ? withdrawn ? inventory() : inventory('Owner')
      : Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([read('Owner')]);
    const { scan } = page.refresh;
    page.holdLayout();
    page.save();
    expect(scan.guard().check()).toBe(false);
    page.refresh.refresh();
    await advance(500);
    expect(scan.decision(saved)).toBe('waiting');
    page.releaseLayout();
    await advance(100);
    expect(reread).not.toHaveBeenCalled();
    expect(scan.decision(saved)).toBe('confirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('settles a pending save only after a rolling inventory withdrawal applies', async () => {
    const page = harness({ background: true });
    vi.spyOn(RefreshTransport.prototype, 'inventory').mockResolvedValue(snapshot());
    const reread = vi.spyOn(RefreshTransport.prototype, 'read').mockRejectedValue(new DOMException('Deferred', 'AbortError'));
    page.start([read('Owner')]);
    const { refresh: { scan } } = page;
    page.holdLayout();
    await advance(59_000);
    page.save();
    await advance(2_100);
    expect(reread).toHaveBeenCalledOnce();
    expect(page.publish.mock.lastCall?.[0].localSnapshot?.owners).toEqual([]);
    expect(scan.guard().check()).toBe(false);
    page.releaseLayout();
    expect(scan.protected(saved)).toBe(false);
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('keeps a disputed target protected after publication over the reference cap until a complete reread', async () => {
    const actions = Object.fromEntries(Array.from({ length: maxEnrichmentOwners }, (_, i) => [`Link ${i}`, { node: 'Peer', action: 'Go' }]));
    const full = read('Owner', { actions });
    expect(full.prepared.connections.size).toBe(maxEnrichmentOwners);
    const conflict = read('Owner', { actions: { Link: { node: 'Remembered', action: 'Go' }, LINK: { node: 'Other', action: 'Go' } } });
    expect(conflict.prepared.connections.size).toBe(0);
    const reread = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValueOnce(conflict)
      .mockResolvedValueOnce({ ...read('Owner'), outcome: 'partial' }).mockResolvedValueOnce(read('Owner'));
    const page = harness();
    page.start([full]);
    const { scan } = page.refresh;
    const reviewed = scan.guard();
    expect(reviewed.check()).toBe(true);
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(100);
    expect(reviewed.signal.aborted).toBe(true);
    expect(scan.protected(saved)).toBe(true);
    page.releaseLayout();
    await advance(0);
    expect(scan.protected(saved)).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.guard().check()).toBe(false);
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    expect(reread).toHaveBeenCalledTimes(2);
    expect(scan.guard().check()).toBe(false);
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    expect(reread).toHaveBeenCalledTimes(3);
    expect(scan.protected(saved)).toBe(false);
    expect(scan.decision(saved)).toBe('unconfirmed');
    expect(scan.guard().check()).toBe(true);
    expect(reviewed.check()).toBe(false);
  });

  it('keeps overflow across replacement scans until the listed owner is authoritatively reread', async () => {
    const actions = Object.fromEntries(Array.from({ length: maxEnrichmentOwners }, (_, i) => [`Link ${i}`, { node: 'Peer', action: 'Go' }]));
    const conflict = read('Owner', { actions: { Link: { node: 'Remembered', action: 'Go' }, LINK: { node: 'Other', action: 'Go' } } });
    const rolling = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValueOnce(conflict);
    let mode = 'failed read';
    const page = harness({ fetch: async url => {
      if (String(url).endsWith('/nodeURLs')) return Response.json([]);
      if (String(url) === '/REST') {
        if (mode === 'failed list') return new Response(null, { status: 503 });
        if (mode === 'limited list') return Response.json({ nodes: { Invalid: 5 } });
        return inventory('Owner', 'Unrelated');
      }
      return mode === 'recovered' && String(url).endsWith('/Owner/REST/remote')
        ? Response.json(atRest) : new Response(null, { status: 503 });
    } });
    page.start([read('Owner', { actions })]);
    const { refresh } = page;
    const { scan } = refresh;
    refresh.refresh(ownerKey);
    await advance(100);
    expect(scan.decision(saved)).toBe('waiting');
    for (mode of ['failed read', 'failed list', 'limited list', 'failed read', 'recovered']) {
      refresh.refresh();
      await advance(2_000);
      expect(refresh.scanning).toBe(false);
      const omitted = mode.endsWith('list');
      expect(page.summary.mock.lastCall?.[0].counts).toMatchObject({ total: omitted ? 0 : 2,
        unsuccessful: omitted ? 0 : mode === 'recovered' ? 1 : 2 });
      expect(scan.decision(saved), mode).toBe(mode === 'recovered' ? 'unconfirmed' : 'waiting');
      expect(scan.guard().check()).toBe(mode === 'recovered');
      expect(scan.protected(saved)).toBe(mode !== 'recovered');
    }
    expect(rolling).toHaveBeenCalledOnce();
  });

  it('retains named disputed targets only for removal through omissions and releases them on an authoritative empty list', async () => {
    let reply = () => Response.json({ nodes: { Invalid: 5 } });
    const page = harness({ fetch: async url => String(url) === '/REST' ? reply() :
      String(url).endsWith('/nodeURLs') ? Response.json([]) : new Response(null, { status: 503 }) });
    page.start([read('Owner', { actions: { Link: { node: 'Remembered', action: 'Go' }, LINK: { node: 'Other', action: 'Go' } } })]);
    const { refresh } = page;
    const { scan } = refresh;
    for (reply of [() => Response.json({ nodes: { Invalid: 5 } }), () => inventory('Owner'), () => inventory('Owner')]) {
      refresh.refresh();
      await advance(2_000);
      expect(scan.decision(saved)).toBe('current');
      expect(scan.decision(key('Unrelated'))).toBe('unconfirmed');
      expect(scan.guard().check()).toBe(true);
      expect(page.summary.mock.lastCall?.[1].has(saved)).toBe(false);
      expect(page.addresses.mock.lastCall?.[0].has(saved)).toBe(false);
    }
    reply = () => inventory();
    refresh.refresh();
    await advance(2_000);
    expect(scan.protected(saved)).toBe(false);
    expect(scan.decision(saved)).toBe('confirmed');
    expect(scan.guard().check()).toBe(true);
  });

  it('revokes a guard and protects the new target of an equal-shaped alias conflict before publication', async () => {
    const conflicting = (name: string) => read('Owner', { actions: {
      'Power On': { node: name, action: 'On' }, 'Power-On': { node: 'Another', action: 'On' }
    }, events: {} });
    const before = conflicting('Previous');
    const after = conflicting('Remembered');
    expect(before.prepared.conflicts).toHaveLength(1);
    expect(resultKey(before)).toBe(resultKey(after));
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(after);
    const page = harness();
    page.start([before]);
    const { scan } = page.refresh;
    expect(scan.protected(saved)).toBe(false);
    expect(scan.protected(key('Previous'))).toBe(true);
    const review = scan.guard();
    expect(review.check()).toBe(true);
    expect(scan.decision(saved)).toBe('unconfirmed');
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(100);
    expect(review.signal.aborted).toBe(true);
    expect(scan.protected(saved)).toBe(true);
    expect(scan.guard().check()).toBe(false);
    page.releaseLayout();
    await advance(0);
    expect(scan.decision(saved)).toBe('current');
  });

  it.each(['https://peer.test', 'http://blocked.test'])('protects a new HTTP advertisement behind publication (%s)', async peer => {
    const page = harness({ background: true, fetch: async url => String(url) === '/REST' ? inventory()
      : Response.json([{ node: 'Remembered', address: `${peer}/nodes/Remembered/` }]) });
    page.refresh.remember(saved, 'Remembered');
    page.start([]);
    const { scan } = page.refresh;
    const reviewed = scan.guard();
    page.holdLayout();
    await advance(124_100);
    expect(page.publish.mock.calls.flatMap(([batch]) => batch.discoveries)).toEqual([
      expect.objectContaining({ owner: expect.objectContaining({ key: saved }), lookupState: peer.startsWith('https') ? 'found' : 'blocked' })
    ]);
    expect(page.applied).not.toHaveBeenCalled();
    expect(reviewed.signal.aborted).toBe(true);
    expect(scan.protected(saved)).toBe(true);
    expect(scan.guard().check()).toBe(false);
    page.releaseLayout();
    expect(scan.decision(saved)).toBe('current');
  });
});

describe('TopologyRefresh session', () => {
  it('checks both kinds during startup, following the viewport without repeating fresh reads after handoff', async () => {
    let visible = key('Bravo');
    const page = harness({ background: true, health: true, inView: candidate => candidate === visible,
      fetch: async url => Response.json(String(url).endsWith('remoteEvents')
        ? { Listen: { name: 'Listen', node: 'Peer', eventPoint: 'Ready', bindingState: 'Wired' } }
        : { Link: { name: 'Link', node: 'Peer', action: 'Go', bindingState: 'ResolutionFailure' } }) });
    const listening = { actions: {}, events: { Listen: { node: 'Peer', event: 'Ready' } } };
    page.progress([read('Alpha', listening), read('Bravo', bindings('Peer', 'Go')), read('Charlie', listening)],
      snapshot('Alpha', 'Bravo', 'Charlie', 'Peer'), 'pending');
    await advance(10);
    expect(page.refresh.scanning).toBe(true);
    expect(page.owner('Bravo')?.samples).toMatchObject([{ state: 'ResolutionFailure', fault: true }]);
    visible = key('Charlie');
    await advance(REFRESH_REQUEST_SPACING_MS);
    expect(page.owner('Charlie')?.samples).toMatchObject([{ state: 'Wired', fault: false }]);
    expect(page.refresh.scanning).toBe(true);
    page.progress([], snapshot('Alpha', 'Bravo', 'Charlie', 'Peer'), 'complete', true);
    page.refresh.started();
    await advance(10_000);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${origin}/nodes/Bravo/REST/remoteActions`, `${origin}/nodes/Charlie/REST/remoteEvents`,
      `${origin}/nodes/Alpha/REST/remoteEvents`, `${origin}/nodes/Peer/REST/remote`
    ]);
  });

  it.each(['local', 'remote'])('checks a new %s owner only after publication, alongside ongoing discovery', async source => {
    const pending = deferred<Response>();
    const base = `${source === 'local' ? origin : 'https://new.test'}/nodes/New/`;
    const page = harness({ health: true, background: true, fetch: async input => {
      switch (String(input)) {
        case '/REST': return source === 'local' ? inventory('New', 'Slow') : inventory('Slow');
        case `${origin}/REST/nodeURLs`: return Response.json(source === 'local' ? [] : [{ node: 'New', address: base }]);
        case `${base}REST/remote`: return Response.json(bindings('Slow', 'Go'));
        case `${base}REST/remote/schema`: return Response.json({ type: 'object', properties: {
          actions: { type: 'object', properties: { Link: { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } } } }
        } });
        case `${origin}/nodes/Slow/REST/remote`: return pending.promise;
        case `${base}REST/remoteActions`:
          return Response.json({ Link: { name: 'Link', node: 'Slow', action: 'Go', bindingState: 'ResolutionFailure' } });
        default: throw new Error('Unexpected request');
      }
    } });
    page.start([read('Old', bindings('Old', 'Go'))]);
    page.holdLayout();
    page.refresh.refresh();
    await advance(300);
    expect(page.fetcher).toHaveBeenCalledTimes(5);
    expect(page.fetcher.mock.lastCall?.[0]).toBe(`${base}REST/remote/schema`);
    page.releaseLayout();
    await advance(300);
    expect(page.refresh.scanning).toBe(true);
    expect(page.owner('New')?.samples).toMatchObject([{ fault: true }]);
    expect(page.fetcher.mock.lastCall?.[1]).toMatchObject({ credentials: source === 'local' ? 'same-origin' : 'omit' });
    pending.resolve(Response.json(atRest));
    await advance(5_000);
    expect(page.refresh.scanning).toBe(false);
    expect(page.fetcher).toHaveBeenCalledTimes(6);
  });

  it('cancels an early check on save and ignores its late failure report', async () => {
    const result = deferred<Response>();
    const page = harness({ health: true, background: true, fetch: async () => result.promise });
    page.progress([read('Owner', bindings('Owner', 'Go'))]);
    await advance(10);
    const signal = page.fetcher.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    page.save();
    expect(signal?.aborted).toBe(true);
    result.resolve(Response.json({ Link: { name: 'Link', node: 'Owner', action: 'Go', bindingState: 'ResolutionFailure' } }));
    await advance(10_000);
    expect(page.owner()).toMatchObject({ samples: [], eligible: 0 });
    expect(page.fetcher).toHaveBeenCalledTimes(1);
  });

  it('allows an unrelated manual read after handoff even when scan status is waiting for a physical lease', async () => {
    const stuck = deferred<Response>();
    const page = harness({ health: true, background: true, fetch: async url => {
      if (String(url).endsWith('/First/REST/remoteActions')) return stuck.promise;
      return Response.json(atRest);
    } });
    page.progress([read('First', bindings('Peer', 'Go')), read('Second', bindings('Peer', 'Go')), read('Peer')]);
    // The first fetch ignores cancellation and still owns the physical
    // background lane. The second check has started waiting for admission.
    await advance(4_000);
    expect(page.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    page.progress([], snapshot('First', 'Second', 'Peer'), 'complete', true);
    page.refresh.started();
    page.refresh.refresh(key('Peer'));
    await advance(3_000);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${origin}/nodes/First/REST/remoteActions`, `${origin}/nodes/Peer/REST/remote`
    ]);
    stuck.resolve(Response.json({}));
    await advance(100);
    expect(page.fetcher.mock.lastCall?.[0]).toBe(`${origin}/nodes/Second/REST/remoteActions`);
  });

  it('keeps manual and save requests moving when the offscreen turn waits for a cancelled physical read', async () => {
    const stuck = deferred<Response>();
    const page = harness({ health: true, background: true, inView: candidate => candidate !== key('Offscreen'),
      fetch: async url => String(url).endsWith('/Owner/REST/remoteActions') ? stuck.promise : Response.json(atRest) });
    const results = ['Offscreen', 'First', 'Second', 'Third', 'Owner'].map(name => read(name, bindings('Peer', 'Go')));
    page.progress([...results, read('Peer')]);
    await advance(3 * REFRESH_REQUEST_SPACING_MS + 10);
    expect(page.fetcher.mock.lastCall?.[0]).toBe(`${origin}/nodes/Owner/REST/remoteActions`);
    page.save();
    page.refresh.refresh(key('Peer'));
    page.progress([], snapshot('Offscreen', 'First', 'Second', 'Third', 'Owner', 'Peer'), 'complete', true);
    page.refresh.started();
    // Fairness grants the next turn to Offscreen, but that job cannot get
    // the physical background lane until the cancelled Owner fetch settles.
    await advance(3 * REFRESH_REQUEST_SPACING_MS + 100);
    expect(page.fetcher.mock.calls.slice(4).map(([url]) => String(url)).sort()).toEqual([
      `${origin}/nodes/Owner/REST/remote`, `${origin}/nodes/Peer/REST/remote`
    ]);
    stuck.resolve(Response.json({}));
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    expect(page.fetcher.mock.lastCall?.[0]).toBe(`${origin}/nodes/Offscreen/REST/remoteActions`);
  });

  it('follows the current view for rolling health reads without re-reading fresh bindings', async () => {
    let visible = key('Charlie');
    const page = harness({ background: true, health: true, inView: candidate => candidate === visible,
      fetch: async () => Response.json({ Link: { name: 'Link', node: 'Peer', action: 'Go', bindingState: 'Wired' } }) });
    page.start([...['Alpha', 'Bravo', 'Charlie'].map(name => read(name, bindings('Peer', 'Go'))), read('Peer')]);
    await advance(1);
    visible = key('Bravo');
    await advance(2 * REFRESH_REQUEST_SPACING_MS);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(
      ['Charlie', 'Bravo', 'Alpha'].map(name => `${origin}/nodes/${name}/REST/remoteActions`));
  });

  it.each([false, true])('converges across 71 owners and rotates shared retries (persistent inspector: %s)', async inspected => {
    const names = Array.from({ length: 71 }, (_, i) => `Trial${i}`);
    const rows = names.flatMap(node => ['a', 'b'].map(host => ({ node, address: `https://${host}.test/nodes/${node}/` })));
    const dead: number[] = [];
    const healthy: string[] = [];
    const page = harness({ background: true, fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname.endsWith('/nodeURLs')) return Response.json(rows);
      if (url.hostname === 'b.test') {
        if (url.pathname.endsWith('/remote')) dead.push(performance.now());
        throw new TypeError('unavailable');
      }
      if (url.pathname.endsWith('/remote')) healthy.push(url.pathname);
      return Response.json({ actions: {}, events: {} });
    } });
    page.start([]);
    page.refresh.refresh();
    // Two GETs per owner, 2s rolling slots; allow one extra slot per owner
    // for inventory, hint expiry, cooldown and startup handoff.
    await advance(71 * 6000);
    expect(names.filter(name => page.owner(name)?.address?.state !== 'selected')).toEqual([]);
    expect(dead.length).toBe(71);
    expect(new Set(healthy).size).toBe(71);
    expect(healthy.length).toBeLessThanOrEqual(75); // four initially staged at most
    expect(dead.slice(5).every((at, i) => at - dead[i + 4]! >= 4000)).toBe(true);
    if (inspected) page.refresh.inspect(key('Trial17'));
    const reads = healthy.length;
    await advance(600_000);
    expect(dead).toHaveLength(71);
    expect(healthy).toHaveLength(reads);
    await advance(600_000);
    expect(dead.length).toBe(72); // one retry after the shared 900s cooldown
    expect(healthy.length).toBe(reads + 1);
    for (let window = 2; window <= 4; window++) {
      await advance(900_000);
      expect(dead).toHaveLength(71 + window);
      expect(healthy).toHaveLength(reads + window);
    }
    expect(new Set(healthy.slice(reads)).size).toBe(4);
  });

  it.each(['HTTPS', 'empty', 'HTTPS + HTTP'])('defers a previously read exact-only reference in a dirty full scan (exact: %s)', async reply => {
    let dirty = false;
    const routes = [{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }];
    if (reply === 'HTTPS + HTTP') routes.push({ node: 'Peer', address: 'http://mixed.test/nodes/Peer/' });
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory('Owner');
      const url = new URL(String(input), origin);
      if (url.pathname.endsWith('/nodeURLs')) return Response.json(dirty ? [false] : []);
      if (url.pathname.endsWith('/nodeURLsForNode')) return Response.json(dirty && reply === 'empty' ? [] : routes);
      return Response.json(bindings('Peer', url.hostname === 'peer.test' ? 'Remote' : 'Local'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(3000);
    const remote = [...graph.connections.entries()].find(([, row]) => localGraphExactAssignment(row)?.endpoint === 'Remote')![0];
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith('http://'))).toBe(false);
    dirty = true;
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(3000);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).endsWith('/nodeURLsForNode'))).toBe(true);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith('https://peer.test/') || String(url).startsWith('http://'))).toBe(false);
    expect(graph.connections.get(remote)).toBeDefined();
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer')).toEqual([]);
    expect(graph.connections.get(remote)?.historical).not.toBe(true);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', inventory: { state: 'limited' },
      counts: { pending: 1, noRoute: 0, unsuccessful: 0 } });
  });

  it.each([
    { unsafe: false, expired: false }, { unsafe: true, expired: false },
    { unsafe: false, expired: true }, { unsafe: true, expired: true }
  ])('reconciles a superseded early exact lookup against unscoped inventory (unsafe: $unsafe, expired: $expired)', async ({ unsafe, expired }) => {
    let dirty = false;
    const bulk = deferred<Response>(), exact = deferred<Response>();
    const address = 'https://peer.test/nodes/Peer/';
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory('Owner');
      if (url.endsWith('/nodeURLs')) return dirty ? bulk.promise : Response.json([]);
      if (url.endsWith('/nodeURLsForNode')) return dirty ? exact.promise : Response.json([{ node: 'Peer', address }]);
      if (url.endsWith('/nodes/Owner/REST/remote')) return Response.json(bindings('Peer', 'Local'));
      if (url === `${address}REST/remote`) return Response.json(bindings('Peer', 'Remote'));
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1500);
    const remote = [...graph.connections.entries()].find(([, row]) => localGraphExactAssignment(row)?.endpoint === 'Remote')![0];

    dirty = true;
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(1500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toContain(`${origin}/REST/nodeURLsForNode`);
    bulk.resolve(Response.json(unsafe ? [false, { node: 'Peer', address: `${address}?unsafe` }] : [false]));
    await advance(100);
    expect(page.applied.mock.lastCall?.[0].inventory).toMatchObject({ state: 'limited', reason: 'malformed-rows' });
    expect(page.refresh.scanning).toBe(true);
    if (expired) {
      await advance(3001);
      const lookup = page.fetcher.mock.calls.find(([url]) => String(url).endsWith('/nodeURLsForNode'));
      expect(lookup?.[1]?.signal?.aborted).toBe(true);
      expect(page.refresh.scanning).toBe(true); // keep the physical slot until settlement
    }
    exact.resolve(Response.json([]));
    await advance(500);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith(address))).toBe(false);
    const observations = page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer');
    if (unsafe) {
      expect(observations).toMatchObject([{ outcome: 'unsuccessful', reason: 'policy-blocked', issues: ['identity-conflict', 'unsafe-route'] }]);
      expect(graph.connections.get(remote)?.historical).toBe(true);
    } else {
      expect(observations).toEqual([]);
      expect(graph.connections.get(remote)).toBeDefined();
      expect(graph.connections.get(remote)?.historical).not.toBe(true);
    }
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', counts: { pending: unsafe ? 0 : 1, unsuccessful: unsafe ? 1 : 0, noRoute: 0 } });
  });

  it('reports a real timeout when the exact lookup starts after unscoped inventory settled', async () => {
    const exact = deferred<Response>();
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory('Owner');
      if (url.endsWith('/nodeURLs')) return Response.json([false]);
      if (url.endsWith('/nodes/Owner/REST/remote')) return Response.json(bindings('Peer', 'Local'));
      if (url.endsWith('/nodeURLsForNode')) return exact.promise;
      throw new Error('Unexpected synthetic request');
    } });
    page.start([]);
    page.refresh.refresh();
    await advance(4500);
    exact.resolve(Response.json([]));
    await advance(500);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer'))
      .toMatchObject([{ outcome: 'unsuccessful', reason: 'lookup-timeout' }]);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', counts: { pending: 0, unsuccessful: 1, lookupFailed: 1 } });
  });

  it.each([false, true])('distinguishes a retained mixed-content warning from a real unsafe block (unsafe: %s)', async unsafe => {
    const a = { node: 'Peer', address: 'https://a.test/nodes/Peer/' };
    const b = { node: 'Peer', address: 'https://b.test/nodes/Peer/' };
    const http = { node: 'Peer', address: 'http://mixed.test/nodes/Peer/' };
    let rows = [a, b, http];
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory();
      if (url.endsWith('/nodeURLs')) return Response.json(rows);
      if (url === 'https://a.test/REST' || url === 'https://b.test/REST') return Response.json({});
      if (url === `${a.address}REST/remote` || url === `${b.address}REST/remote`) return Response.json(bindings('Peer', 'Remote'));
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1500);
    const wire = [...graph.connections.keys()][0]!;
    expect(graph.connections.get(wire)).toBeDefined();
    const requested = page.fetcher.mock.calls.map(([url]) => String(url));
    expect(requested.filter(url => url.endsWith('/REST/remote')).sort()).toEqual([`${a.address}REST/remote`, `${b.address}REST/remote`]);
    expect(requested.some(url => url.startsWith('http://'))).toBe(false);
    expect(page.refresh.addressSession.current({ name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) })?.issues).toEqual(['mixed-content']);

    const node = unsafe ? 'Peer' : 'Unrelated';
    rows = [a, { node, address: `http://[fe80::1%25eth0]:8085/nodes/${node}/` }];
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`]);
    const peerOutcomes = page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer');
    if (unsafe) {
      expect(peerOutcomes).toMatchObject([{ outcome: 'unsuccessful', reason: 'policy-blocked', issues: ['mixed-content', 'unsafe-route'] }]);
      expect(graph.connections.get(wire)?.historical).toBe(true);
    } else {
      expect(peerOutcomes).toEqual([]);
      expect(graph.connections.get(wire)?.historical).not.toBe(true);
    }
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', inventory: { state: 'limited' } });
  });

  it('re-publishes the same winner after a new alternative and preserves current wires through a dirty scan', async () => {
    const a = { node: 'Peer', address: 'https://a.test/nodes/Peer/' };
    const b = { node: 'Peer', address: 'https://b.test/nodes/Peer/' };
    let rows: unknown[] = [a];
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      if (String(input).endsWith('/nodeURLs')) return Response.json(rows);
      return Response.json(bindings('Peer', 'same'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    for (const ads of [[a], [a, b], [a, false]]) {
      rows = ads;
      page.fetcher.mockClear();
      page.refresh.refresh();
      await advance(2000);
      expect(graph.connections.size).toBe(1);
      expect([...graph.connections.values()][0]?.historical).not.toBe(true);
      if (ads.includes(false)) {
        expect(page.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/remote'))).toHaveLength(0);
        expect(page.addresses.mock.lastCall?.[0].size).toBe(0);
      } else expect(graph.nodes.get(localGraphNodeId(key('Peer')))?.hostEvidence).toBe('a.test');
    }
  });

  it.each([false, true])('preserves omitted wires on a single-route alias collision (remember=%s)', async remember => {
    const target = { node: 'Peer', action: 'Play' };
    let actions: Record<string, typeof target> = { OldLink: target };
    const page = harness({ remember, fetch: async input => {
      if (input === '/REST') return inventory();
      if (String(input).endsWith('/nodeURLs')) return Response.json([{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }]);
      return Response.json({ actions, events: {} });
    } });
    const graph = buildLocalGraph({ locals: [] });
    if (remember) {
      const saved = new RememberedProjection(new RememberedViewState(), () => true);
      saved.attach(graph, [], startTime);
      page.applied.mockImplementation(batch => { saved.patch(batch, Date.now()); });
    } else page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1000);
    expect(graph.connections.size).toBe(1);
    const old = [...graph.connections.keys()][0]!;
    actions = { NewLink: target, NEWLINK: target };
    page.refresh.refresh();
    await advance(1000);
    expect(page.owner('Peer')?.address?.reason).toBe('partial');
    expect(graph.connections.get(old)?.historical).toBe(true);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).at(-1)?.outcome).toBe('partial');
    actions = {};
    page.refresh.refresh();
    await advance(1000);
    expect(graph.connections.size).toBe(0);
  });

  it.each(['full', 'rolling'])('clears lost presence for an over-limit advertisement without granting a route (%s)', async mode => {
    let count = 0;
    const page = harness({ background: mode === 'rolling', fetch: async input => {
      if (input === '/REST') return inventory();
      if (!String(input).endsWith('/nodeURLs')) throw new Error('No owner inspection allowed');
      return Response.json(Array.from({ length: count }, (_, i) => ({ node: 'Peer', address: `https://peer${i}.test/nodes/Peer/` })));
    } });
    const scan = async () => {
      if (mode === 'full') page.refresh.refresh();
      await advance(mode === 'full' ? 1000 : 130_000);
    };
    page.start([{ ...read('Peer'), source: 'remote', lookupState: 'found' }], snapshot());
    await scan();
    await scan();
    expect(page.owner('Peer')).toMatchObject({ presence: 'lost', lastConfirmedAt: startTime });
    count = 9;
    await scan();
    expect(page.owner('Peer')?.address?.reason).toBe('address-limit');
    expect(page.owner('Peer')?.lastConfirmedAt).toBeGreaterThan(startTime);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(page.fetcher.mock.calls.every(([url]) => url === '/REST' || String(url).endsWith('/nodeURLs'))).toBe(true);
  });

  it('withdraws navigation on address overflow without downgrading wires from a comparison that never ran', async () => {
    let advertised = 2;
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname === '/REST/nodeURLs') return Response.json(Array.from({ length: advertised }, (_, i) =>
        ({ node: 'Peer', address: `https://peer${i}.test/nodes/Peer/` })));
      if (url.pathname === '/REST') return Response.json({});
      return Response.json(bindings('Peer', 'Play'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(3000);
    const peer = key('Peer');
    const wire = [...graph.connections.keys()][0]!;
    expect(graph.connections.get(wire)?.historical).not.toBe(true);
    expect(page.addresses.mock.lastCall?.[0].has(peer)).toBe(true);

    advertised = 9;
    page.refresh.refresh();
    await advance(3000);
    expect(page.owner('Peer')?.address).toMatchObject({ reason: 'address-limit', state: 'incomplete' });
    expect(page.addresses.mock.lastCall?.[0].has(peer)).toBe(false);
    expect(graph.nodes.get(localGraphNodeId(peer))?.hostEvidence).toBeUndefined();
    expect(graph.connections.get(wire)).toBeDefined();
    expect(graph.connections.get(wire)?.historical).not.toBe(true);

    const steps = vi.spyOn(RefreshTransport.prototype, 'step');
    page.applied.mockClear();
    page.refresh.refresh(peer);
    await advance(31_000);
    expect(steps).toHaveBeenCalledTimes(1);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results)).toEqual([]);
    expect(page.owner('Peer')?.address?.reason).toBe('address-limit');
    expect(graph.connections.get(wire)?.historical).not.toBe(true);
    expect(page.fetcher.mock.calls.filter(([input]) => String(input).endsWith('/REST/remote'))).toHaveLength(2);
  });

  it('keeps conflicting claims across full scans and rolling failures; only agreement or withdrawal restores a winner', async () => {
    let peers = ['a', 'b'];
    let mode: 'conflict' | 'failure' | 'agree' = 'conflict';
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname === '/REST/nodeURLs') return Response.json(peers.map(peer => ({ node: 'Peer', address: `https://${peer}.test/nodes/Peer/` })));
      if (url.pathname === '/REST') return Response.json({});
      if (url.hostname === 'b.test' && mode === 'failure') throw new TypeError();
      return Response.json(bindings('Peer', mode === 'conflict' ? url.host : 'same'));
    } });
    page.start([]);
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    const scan = async (manual = false) => {
      page.refresh.refresh(manual ? key('Peer') : undefined);
      await advance(3000);
      expect(page.refresh.scanning).toBe(false);
      expect(page.owner('Peer')?.presence).toBeUndefined();
      return page.owner('Peer')?.address;
    };
    expect(await scan()).toMatchObject({ state: 'conflict', reason: 'configuration-disagreement' });
    const view = page.addresses.mock.lastCall![0];
    expect(view.size).toBe(0);
    expect(graph.connections.size).toBe(0);
    mode = 'failure';
    expect(await scan(true)).toMatchObject({ state: 'conflict', reason: 'unresolved-disagreement' });
    expect(await scan()).toMatchObject({ state: 'conflict', reason: 'unresolved-disagreement' });
    expect(view.size).toBe(0);
    mode = 'agree';
    expect(await scan(true)).toMatchObject({ state: 'selected', reason: 'agreement', selected: 'https://a.test/nodes/Peer/' });
    expect(view.get(key('Peer'))).toBe('https://a.test/nodes/Peer/');
    expect(graph.connections.size).toBe(1);
    mode = 'conflict';
    expect(await scan()).toMatchObject({ state: 'conflict' });
    expect(view.size).toBe(0);
    expect([...graph.connections.values()][0]?.historical).toBe(true);
    peers = ['b'];
    expect(await scan()).toMatchObject({ state: 'selected', selected: 'https://b.test/nodes/Peer/' });
    expect(graph.nodes.get(localGraphNodeId(key('Peer')))?.hostEvidence).toBe('b.test');
    expect(view.get(key('Peer'))).toBe('https://b.test/nodes/Peer/');
    expect(page.fetcher.mock.calls.filter(([url]) => String(url).endsWith('.test/REST'))).toHaveLength(2);
  });

  it('does not carry peers from interrupted startup into a replacement scan or count reconnect twice', async () => {
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory('Owner') : Response.json([]) });
    const peer = { name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) };
    page.refresh.initial({
      results: [], localSnapshot: snapshot('Owner'), paused: false,
      discoveries: [{ owner: peer, lookupState: 'found' }],
      uiDestinations: new Map([[peer.key, 'https://peer.test/nodes/Peer/']]),
      inventory: { coverage: 'HTTP advertisements only', state: 'complete', local: 'known', rows: 1, discardedRows: 0, advertised: 1, omittedAdmissions: 0 },
      counts: { total: 2, pending: 2, read: 0, partial: 0, unsuccessful: 0,
        unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }
    });
    await advance(1000);
    page.refresh.offline();
    page.freeze();
    page.resume();
    page.start([read('Owner')]);
    await advance(5000);
    expect(page.fetcher).not.toHaveBeenCalled(); // the replacement scan already revalidated inventory
    expect(page.owner('Peer')).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime });
    expect(page.refresh.complete).toBe(true);
    expect(page.summary.mock.lastCall?.[1].has(peer.key)).toBe(false);
    expect(page.applied.mock.calls.some(([batch]) => batch.retiredKeys?.has(peer.key))).toBe(true);
  });

  function startScan(page: ReturnType<typeof harness>, pass: 'startup' | 'full refresh') {
    if (pass === 'full refresh') { page.start([]); page.refresh.refresh(); return; }
    return startRemoteEnrichment({
      owners: [], readLocalInventory, addresses: page.refresh.addressSession, limiter: getPageEnrichmentLimiter(),
      prepare: (owner, bindings) => prepareRemoteOwnerInspection(owner, bindings, new Map()),
      apply(batch) {
        page.refresh.initial(batch);
        if (batch.finish) page.refresh.started();
      }
    });
  }

  it.each(['startup', 'full refresh'] as const)('retains distinct hidden inventory receipt times during %s', async pass => {
    const locals = deferred<Response>();
    const advertisements = deferred<Response>();
    const localRead = `${origin}/nodes/Owner/REST/remote`;
    const healthyRead = `${origin}/nodes/Healthy/REST/remote`;
    const peerRead = 'https://peer.test/nodes/Peer/REST/remote';
    const bulk = `${origin}/REST/nodeURLs`;
    const page = harness({ fetch: async input => {
      switch (String(input)) {
        case '/REST': return locals.promise;
        case bulk: return advertisements.promise;
        case 'https://peer.test/REST': return Response.json({});
        case healthyRead: return Response.json(atRest);
        case localRead: case peerRead: return new Response(null, { status: 503 });
        default: throw new Error(`Unexpected URL ${String(input)}`);
      }
    } });
    const requests = () => page.fetcher.mock.calls.map(([input]) => String(input));
    const scheduler = startScan(page, pass);
    await advance(20);
    expect(requests()).toEqual(['/REST', bulk]);

    scheduler?.freeze();
    page.freeze();
    await advance(5_000);
    const localReceipt = Date.now();
    locals.resolve(inventory('Owner', 'Healthy'));
    await advance(25_000);
    const httpReceipt = Date.now();
    advertisements.resolve(Response.json([{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }]));
    await advance(120_000);
    expect(requests()).toEqual(['/REST', bulk]);
    expect(page.owner()).toBeUndefined();
    expect(page.owner('Peer')).toBeUndefined();

    const resumedAt = Date.now();
    page.resume();
    scheduler?.resume();
    await advance(3_000);
    expect(requests().filter(url => [localRead, peerRead, healthyRead].includes(url)).sort()).toEqual([localRead, peerRead, healthyRead].sort());
    expect(requests().filter(url => url === '/REST' || url === bulk)).toEqual(['/REST', bulk]);
    expect(page.refresh.scanning).toBe(false);
    expect.soft(page.owner()).toMatchObject({ lastConfirmedAt: localReceipt, unavailable: true });
    expect.soft(page.owner('Peer')).toMatchObject({ lastConfirmedAt: httpReceipt, unavailable: true });
    expect(page.owner()?.lastAttempt).toBeGreaterThanOrEqual(resumedAt);
    expect(page.owner('Peer')?.lastAttempt).toBeGreaterThanOrEqual(resumedAt);
    // The retained inventory must not overwrite a later successful inspection.
    const healthy = page.owner('Healthy');
    expect(healthy?.lastRead).toBeGreaterThanOrEqual(resumedAt);
    expect(healthy).toMatchObject({ lastConfirmedAt: healthy?.lastRead, unavailable: false });
  });

  it.each(['startup', 'full refresh'] as const)('records the exact sighting after a name-only bulk row despite a failed GET during %s', async pass => {
    const exact = deferred<Response>();
    const inspection = deferred<Response>();
    const address = 'https://peer.test/nodes/Peer/';
    const page = harness({ fetch: async input => {
      switch (String(input)) {
        case '/REST': return inventory('Owner');
        case `${origin}/REST/nodeURLs`: return Response.json([{ node: 'Peer', address: null }]);
        case `${origin}/nodes/Owner/REST/remote`: return Response.json(bindings('Peer', 'Play'));
        case `${origin}/REST/nodeURLsForNode`: return exact.promise;
        case 'https://peer.test/REST': return Response.json({});
        case `${address}REST/remote`: return inspection.promise;
        default: throw new Error(`Unexpected URL ${String(input)}`);
      }
    } });
    startScan(page, pass);
    await advance(500);
    const requests = () => page.fetcher.mock.calls.map(([input]) => String(input));
    expect(requests()).toContain(`${origin}/REST/nodeURLsForNode`);
    expect(page.owner('Peer')?.lastConfirmedAt).toBeUndefined();
    const receipt = Date.now();
    exact.resolve(Response.json([{ node: 'Peer', address }]));
    await advance(500);
    expect(requests()).toContain(`${address}REST/remote`);
    // Startup publishes deltas; full refresh stages inventory until commit.
    expect(page.owner('Peer')?.lastConfirmedAt).toBe(pass === 'startup' ? receipt : undefined);
    const failedAt = Date.now();
    inspection.resolve(new Response(null, { status: 503 }));
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(page.owner('Peer')).toMatchObject({ lastConfirmedAt: receipt, lastAttempt: failedAt, unavailable: true });
  });

  it.each(['startup', 'full refresh', 'targeted'] as const)('keeps the selected GET receipt separate from a later failed alternative during %s', async pass => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const rows = ['a', 'b'].map(host => ({ node: 'Peer', address: `https://${host}.test/nodes/Peer/` }));
    const page = harness({ fetch: async input => {
      switch (String(input)) {
        case '/REST': return inventory();
        case `${origin}/REST/nodeURLs`: case `${origin}/REST/nodeURLsForNode`: return Response.json(rows);
        case 'https://a.test/REST': case 'https://b.test/REST': return Response.json({});
        case 'https://a.test/nodes/Peer/REST/remote': return first.promise;
        case 'https://b.test/nodes/Peer/REST/remote': return second.promise;
        default: throw new Error(`Unexpected URL ${String(input)}`);
      }
    } });
    if (pass === 'targeted') {
      page.start([read('Owner', bindings('Peer', 'Go'))]);
      page.refresh.refresh(key('Peer'));
    } else startScan(page, pass);
    const reads = () => page.fetcher.mock.calls.map(([input]) => String(input)).filter(url => url.endsWith('/remote'));
    await advance(800);
    expect(reads()).toEqual(['https://a.test/nodes/Peer/REST/remote']);
    const readAt = Date.now();
    first.resolve(Response.json(atRest));
    await advance(800);
    const failedAt = Date.now();
    second.resolve(new Response(null, { status: 503 }));
    await advance(500);
    expect(reads()).toEqual(rows.map(row => `${row.address}REST/remote`));
    expect(page.owner('Peer')).toMatchObject({ address: { selected: rows[0]!.address }, unavailable: false,
      lastRead: readAt, lastConfirmedAt: readAt, lastAttempt: failedAt });
  });

  it('uses the exact lookup receipt for targeted presence when the later GET fails', async () => {
    const exact = deferred<Response>();
    const inspection = deferred<Response>();
    const address = 'https://peer.test/nodes/Peer/';
    const page = harness({ fetch: async input => String(input).endsWith('/nodeURLsForNode') ? exact.promise : inspection.promise });
    page.start([read('Owner', bindings('Peer', 'Go'))]);
    page.refresh.refresh(key('Peer'));
    await advance(500);
    const lookupAt = Date.now();
    exact.resolve(Response.json([{ node: 'Peer', address }]));
    await advance(500);
    const failedAt = Date.now();
    inspection.resolve(new Response(null, { status: 503 }));
    await advance(500);
    expect(page.fetcher.mock.calls.map(([input]) => String(input))).toEqual([`${origin}/REST/nodeURLsForNode`, `${address}REST/remote`]);
    expect(page.owner('Peer')).toMatchObject({ lastConfirmedAt: lookupAt, lastAttempt: failedAt, unavailable: true });
    expect(page.owner('Peer')?.lastRead).toBeUndefined();
  });

  it('only advances presence on fresh discovery, not a failed read of a cached route', async () => {
    const page = harness();
    const peer = { name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) };
    const failed = { owner: peer, source: 'remote', lookupState: 'found', outcome: 'unsuccessful',
      reason: 'transport', issues: [], attempts: ['transport'] } as const;
    let cached = true;
    vi.spyOn(RefreshTransport.prototype, 'routeIdentity').mockImplementation(k =>
      k === peer.key && cached ? 'https://peer.test/nodes/Peer/' : undefined);
    const fresh = { ...failed, confirmedDiscovery: true as const };
    const reads = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValueOnce(failed).mockResolvedValueOnce(fresh);
    page.start([read('Owner', bindings('Peer', 'Play')), { ...read('Peer'), owner: peer, source: 'remote', lookupState: 'found' }], snapshot('Owner'));
    const confirmed = page.owner('Peer')?.lastConfirmedAt;
    expect(confirmed).toBe(startTime);

    await advance(3000);
    page.refresh.refresh(peer.key);
    await advance(100);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(page.owner('Peer')).toMatchObject({ lastConfirmedAt: confirmed, unavailable: true });
    expect(page.owner('Peer')?.lastAttempt).toBeGreaterThan(startTime);

    // A fresh exact lookup succeeded but the subsequent GET evicted its route.
    cached = false;
    await advance(3000);
    page.refresh.refresh(peer.key);
    await advance(100);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(page.owner('Peer')?.lastConfirmedAt).toBeGreaterThan(startTime + 3000);
    expect(page.owner('Peer')?.unavailable).toBe(true);
  });

  it('accepts save hints between local admission and first progress without authorizing other owners', async () => {
    const page = harness();
    page.refresh.startupLocals(snapshot('Owner'));
    page.save();
    expect(page.refresh.acceptStartupOwner(ownerKey)).toBe(false);
    expect(page.refresh.acceptStartupOwner(key('Elsewhere'))).toBe(true);
    const readOwner = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner'));
    page.start([], snapshot('Owner'));
    await advance(100);
    expect(readOwner).toHaveBeenCalledOnce();
    expect(page.refresh.acceptStartupOwner(ownerKey)).toBe(true);
  });

  it('restarts a manual scan after connectivity loss instead of resuming its old owner routes', async () => {
    const delayed = deferred<Response>();
    let calls = 0;
    const page = harness({ fetch: async url => {
      if (String(url) === '/REST') return ++calls === 1 ? delayed.promise : inventory('Replacement');
      return Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest);
    } });
    page.start([]);
    page.refresh.refresh();
    await advance(50);
    page.refresh.offline();
    page.freeze();
    delayed.resolve(inventory('Old'));
    await advance(500);
    page.resume();
    await advance(2000);
    expect(calls).toBe(2);
    expect(page.fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/remote')))
      .toEqual([`${origin}/nodes/Replacement/REST/remote`]);
    expect(page.refresh.scanning).toBe(false);
  });

  it('invalidates runtime faults immediately when an inventory failure revokes the validated route', async () => {
    let route: string | undefined = 'confirmed-route';
    const page = harness({ health: true, background: true });
    vi.spyOn(RefreshTransport.prototype, 'routeIdentity').mockImplementation(() => route);
    vi.spyOn(RefreshTransport.prototype, 'status').mockResolvedValue({
      Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'ResolutionFailure', bindingStateSeqNum: 8 }
    });
    vi.spyOn(RefreshTransport.prototype, 'inventory').mockImplementation(async () => {
      route = undefined;
      throw new Error('Inventory unavailable');
    });
    page.start([read('Owner', bindings('Owner', 'Start'))]);
    await advance(100);
    expect(page.owner()?.samples[0]?.fault).toBe(true);
    await advance(60_000);
    expect(page.owner()?.samples).toEqual([]);
  });

  it('remembers remote retirement until the last incoming reference also disappears', async () => {
    let peer = true, assigned = true;
    const page = harness({ fetch: async url => {
      const path = String(url);
      if (path === '/REST') return inventory('Owner');
      if (path.endsWith('/nodeURLs')) return Response.json(peer ? [{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }] : []);
      if (path.endsWith('/nodeURLsForNode')) return Response.json([]);
      return Response.json(path.includes('/Owner/') && assigned ? bindings('Peer', 'Play') : atRest);
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    const card = () => graph.nodes.get(localGraphNodeId(key('Peer')))!;
    page.start([]);
    for (const step of [1, 2, 3]) {
      peer = step === 1;
      assigned = step !== 3;
      page.refresh.refresh();
      await advance(3000);
      expect(page.refresh.scanning).toBe(false);
      if (step < 3) expect(lastKnownAt(card())).toBeUndefined();
    }
    expect(lastKnownAt(card())).toBeDefined();
  });

  it('notifies an indirectly invalidated Wired owner on targeted refresh while background checks are paused', async () => {
    const peerKey = key('Peer');
    const peerAddress = 'https://peer.test/nodes/Peer/';
    const ownerRemote = `${origin}/nodes/Owner/REST/remote`;
    let assigned = true;
    const page = harness({ health: true, background: false, fetch: async url => {
      switch (String(url)) {
        case `${origin}/REST/nodeURLsForNode`: return Response.json([{ node: 'Peer', address: peerAddress }]);
        case ownerRemote: return Response.json(assigned ? bindings('Peer', 'Play') : atRest);
        case `${peerAddress}REST/remote`: return Response.json(bindings('Target', 'Start'));
        case `${peerAddress}REST/remoteActions`: return Response.json({
          Link: { name: 'Link', node: 'Target', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 1 }
        });
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    const graph = buildLocalGraph({ locals: [{ name: 'Owner', readState: 'unread' }, { name: 'Target', readState: 'unread' }] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([], snapshot('Owner', 'Target'));
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    page.refresh.refresh(peerKey);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 100);
    expect(page.owner('Peer')?.samples).toMatchObject([{ alias: 'Link', targetKey: key('Target'), endpoint: 'Start', state: 'Wired' }]);
    const peerBinding = localGraphBindingId(peerKey, 'action', 'Link');
    const peerWire = graph.connections.get(peerBinding);
    expect(peerWire).toBeDefined();
    expect(peerWire?.historical).not.toBe(true);
    page.refresh.inspect(key('Target'), peerKey);
    const peerUpdates = vi.fn();
    page.refresh.subscribe(keys => { if (keys.has(peerKey)) peerUpdates(page.owner('Peer')?.samples); });

    assigned = false;
    page.fetcher.mockClear();
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 100);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual([ownerRemote]);
    expect(page.applied.mock.lastCall?.[0].results).toMatchObject([{ owner: { name: 'Owner' }, outcome: 'read' }]);
    expect(graph.connections.has(localGraphBindingId(ownerKey, 'action', 'Link'))).toBe(false);
    expect(graph.connections.get(peerBinding)).toBe(peerWire);
    expect(page.summary.mock.lastCall?.[1].has(peerKey)).toBe(false);
    expect(page.owner('Peer')).toMatchObject({ eligible: 0, samples: [] });
    expect(peerUpdates).toHaveBeenCalledWith([]);
  });

  it('does not treat a host cooldown as a failed inventory or a new status observation', async () => {
    const skip = new DOMException('Host cooldown', 'AbortError');
    const original = bindings('Owner', 'Start');
    const wired = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 1 } };
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner', original));
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockResolvedValueOnce(wired).mockRejectedValue(skip);
    const inventoryPoll = vi.spyOn(RefreshTransport.prototype, 'inventory').mockRejectedValue(skip);
    const page = harness({ background: true, health: true });
    page.start([read('Owner', original)]);
    await advance(100);
    const first = page.owner()?.samples;
    expect(first).toMatchObject([{ state: 'Wired', fault: false }]);
    await advance(70_000);
    expect(inventoryPoll).toHaveBeenCalled();
    // A skipped admission is rescheduled, not charged as a transport failure.
    expect(status.mock.calls.length).toBeGreaterThan(1);
    expect(page.owner()?.samples).toEqual(first);
    expect(page.summary).not.toHaveBeenCalled();
  });

  it('publishes and checks a peer retained from a limited HTTP poll when the same advertisement becomes complete', async () => {
    const peer = { node: 'Peer', address: 'https://peer.test/nodes/Peer/' };
    let polls = 0, reads = 0;
    const page = harness({ background: true, fetch: async url => {
      if (String(url) === '/REST') return inventory();
      if (String(url).endsWith('/nodeURLs')) return Response.json(++polls === 1 ? [peer, false] : [peer]);
      if (String(url) === `${peer.address}REST/remote`) { reads++; return Response.json(bindings('Peer', 'Play')); }
      throw new Error(`Unexpected request ${String(url)}`);
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    await advance(130_000);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('limited');
    expect(page.summary.mock.lastCall?.[1].has(key('Peer'))).toBe(true);
    await advance(150_000);
    expect(polls).toBe(2);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('complete');
    expect(graph.nodes.get(localGraphNodeId(key('Peer')))).toMatchObject({ hostEvidence: 'peer.test', lookupState: 'found' });
    expect(reads).toBe(1);
    expect(graph.connections.size).toBe(1);
    expect(page.owner('Peer')?.unavailable).toBe(false);
    await advance(125_000);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.discoveries)).toHaveLength(1);
  });

  it('recovers unrelated single and multi routes from an unscoped scan in an attributable rolling poll, then manually refreshes', async () => {
    const ad = (node: string, host: string) => ({ node, address: `https://${host}.test/nodes/${node}/` });
    const single = ad('Single', 'one');
    const multi = [ad('Multi', 'one'), ad('Multi', 'two')];
    const bad = { node: 'Bad', address: 'http://[fe80::1%25eth0]:8085/nodes/Bad/' };
    const clean = [single, ...multi];
    let rows: unknown[] = [...clean, false];
    let endpoint = 'Initial';
    const page = harness({ background: true, fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory();
      if (url.endsWith('/nodeURLs')) return Response.json(rows);
      const node = clean.find(row => url === `${row.address}REST/remote`)?.node;
      if (node) return Response.json(bindings(node, endpoint));
      if (url === 'https://one.test/REST' || url === 'https://two.test/REST') return Response.json({});
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(500);
    const gets = () => page.fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/REST/remote'));
    expect(gets()).toEqual([]);
    expect(page.addresses.mock.lastCall?.[0].size).toBe(0);
    const lastComplete = page.refresh.lastInventory;

    rows = [...clean, bad, ad('Bad', 'one')];
    await advance(150_000);
    expect(page.summary.mock.lastCall?.[0].inventory).toMatchObject({ state: 'limited', discardedRows: 1 });
    expect(page.refresh.lastInventory).toBe(lastComplete);
    for (const { node, address } of [single, multi[0]!]) {
      expect(graph.nodes.get(localGraphNodeId(key(node)))).toMatchObject({ hostEvidence: 'one.test', lookupState: 'found' });
      expect(page.owner(node)?.address).toMatchObject({ state: 'selected', selected: address });
      expect(page.addresses.mock.lastCall?.[0].get(key(node))).toBe(address);
      expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), node)).toContain('Initial');
    }
    expect(gets().sort()).toEqual(clean.map(row => `${row.address}REST/remote`).sort());
    expect(page.addresses.mock.lastCall?.[0].has(key('Bad'))).toBe(false);

    endpoint = 'Manual';
    page.refresh.refresh(key('Multi'));
    await advance(500);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Multi').at(-1)).toBe('Manual');
    expect(page.addresses.mock.lastCall?.[0].get(key('Multi'))).toBe(multi[0]!.address);
    expect(gets().every(url => clean.some(row => url === `${row.address}REST/remote`))).toBe(true);
  });

  it.each(['poll', 'full scan'])('retains remote wires through a limited %s, retires the host and owned wires on omission, then restores them', async mode => {
    const peer = { node: 'Peer', address: 'https://peer.test/nodes/Peer/' };
    let rows: unknown[] = [peer];
    const page = harness({ background: true, fetch: async url => {
      if (String(url) === '/REST') return inventory();
      if (String(url).endsWith('/nodeURLs')) return Response.json(rows);
      if (String(url).endsWith('/nodeURLsForNode')) return Response.json([peer]);
      if (String(url) === `${peer.address}REST/remote`) return Response.json(bindings('Peer', 'Play'));
      throw new Error(`Unexpected request ${String(url)}`);
    } });
    const graph = buildLocalGraph({ locals: [] });
    const node = () => graph.nodes.get(localGraphNodeId(key('Peer')));
    const wire = () => [...graph.connections.values()][0];
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(500);
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()).toBeDefined();
    rows = [false];
    if (mode === 'full scan') page.refresh.refresh();
    await advance(mode === 'full scan' ? 500 : 130_000);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('limited');
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()?.historical).not.toBe(true);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    rows = [];
    if (mode === 'full scan') page.refresh.refresh();
    await advance(mode === 'full scan' ? 500 : 150_000);
    expect(page.owner('Peer')?.presence).toBe('missing');
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(node()?.hostEvidence).toBeUndefined();
    expect(lastKnownAt(node()!)).toBeDefined();
    expect(node()?.lookupState).toBeUndefined();
    expect(wire()?.historical).toBe(true);
    rows = [peer];
    await advance(125_000);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()?.historical).not.toBe(true);
  });

  it('removes a previously visible wire when the recipe drops the alias, then restores it on redeclaration', async () => {
    let declared = true;
    const saved = bindings('Owner', 'Go');
    const page = harness({ health: true, fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory('Owner');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/Owner/REST/remote`: return Response.json(saved);
        case `${origin}/nodes/Owner/REST/remote/schema`: return Response.json({ type: 'object', properties: declared ? {
          actions: { type: 'object', properties: { Link: { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } } } }
        } : {} });
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    for (const expected of [1, 0, 1]) {
      declared = expected === 1;
      page.refresh.refresh();
      await advance(1500);
      expect(page.refresh.scanning).toBe(false);
      expect(graph.connections.size).toBe(expected);
      expect(graph.ports.size).toBe(2 * expected);
      expect(page.owner()?.eligible).toBe(expected);
    }
  });

  it.each(['targeted refresh', 'full refresh'] as const)('preserves a fault and sequence watermark when only optional schema changes during %s', async mode => {
    const saved = bindings('Owner', 'Go');
    const schema = { type: 'object', properties: { actions: { type: 'object', properties: {
      Link: { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } }
    } } } };
    const sample = (bindingState: string, bindingStateSeqNum: number) =>
      ({ Link: { name: 'Link', node: 'Owner', action: 'Go', bindingState, bindingStateSeqNum } });
    const fault = sample('ResolutionFailure', 10);
    const stale = deferred<unknown>();
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockResolvedValueOnce(fault).mockReturnValue(stale.promise);
    const configure = vi.spyOn(OwnerHealth.prototype, 'configure');
    let available = true;
    const page = harness({ health: true, fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory('Owner');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/Owner/REST/remote`: return Response.json(saved);
        case `${origin}/nodes/Owner/REST/remote/schema`: return available ? Response.json(schema) : new Response(null, { status: 404 });
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([read('Owner', declaredBindings(saved, schema))]);
    page.refresh.refresh(ownerKey);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 20);
    expect(status).toHaveBeenCalledTimes(1);
    expect(page.owner()?.samples).toMatchObject([{ alias: 'Link', fault: true }]);
    const original = page.owner()?.samples;
    configure.mockClear();
    page.applied.mockClear();
    available = false;
    page.refresh.refresh(mode === 'targeted refresh' ? ownerKey : undefined);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 20);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['Go']);
    expect(configure).not.toHaveBeenCalled();
    expect(page.owner()?.samples).toEqual(original);

    // An older matching tuple cannot become a new baseline after the schema failure.
    if (status.mock.calls.length === 1) page.refresh.refresh(ownerKey);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 20);
    expect(status.mock.calls.length).toBeGreaterThan(1);
    stale.resolve(sample('Wired', 9));
    await advance(20);
    expect(page.owner()).toMatchObject({ eligible: 1, samples: [] });
  });

  it('coalesces early manual refresh until the empty preview is attached', async () => {
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory('Owner') :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.refresh.refresh();
    page.refresh.refresh();
    await advance(500);
    expect(page.fetcher).not.toHaveBeenCalled();
    page.start([]);
    await advance(500);
    expect(page.applied.mock.calls.filter(([batch]) => batch.finish)).toHaveLength(1);
    expect(page.owner()?.name).toBe('Owner');
    expect(page.refresh.scanning).toBe(false);
  });

  it('publishes the first complete poll after a limited full scan already omitted the owner', async () => {
    let limited = true;
    const page = harness({ background: true, fetch: async url => String(url) === '/REST'
      ? limited ? Response.json({ nodes: { Invalid: 5 } }) : inventory()
      : Response.json([]) });
    page.start([read('Owner', bindings('Owner', 'Start'))]);
    page.refresh.refresh();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(page.summary.mock.lastCall?.[0].inventory.local).toBe('limited');
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(false);
    expect(page.owner()?.presence).toBeUndefined();
    page.applied.mockClear();
    limited = false;
    await advance(65_000);
    expect(page.owner()?.presence).toBe('missing');
    expect(page.applied.mock.calls.map(([batch]) => batch.localSnapshot)).toEqual([snapshot()]);
    await advance(65_000);
    expect(page.applied).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('honors a canonical save for a newly discovered local while a peer is held (layout leased: %s)', async leased => {
    const peer = deferred<Response>();
    const name = 'Front Room';
    let reads = 0;
    const page = harness({ savePath: 'FrontRoom', fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory(name, 'Peer');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/FrontRoom/REST/remote`: return Response.json(bindings('Peer', ++reads === 1 ? 'Before' : 'Saved'));
        case `${origin}/nodes/Peer/REST/remote`: return peer.promise;
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([]);
    if (leased) page.holdLayout();
    page.refresh.refresh();
    await advance(500);
    expect(endpoints(page.publish.mock.calls.map(([batch]) => batch), name)).toEqual(['Before']);
    page.applied.mockClear();
    page.save();
    page.save();
    await advance(500);
    expect(reads).toBe(1);
    expect(page.refresh.scanning).toBe(true);
    peer.resolve(Response.json(atRest));
    await advance(500);
    if (leased) expect(reads).toBe(1);
    page.releaseLayout();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), name)).toEqual(['Saved']);
    expect(reads).toBe(2);
  });

  it('does not let a queued local save dispatch against a replacement remote member', async () => {
    const local = deferred<Response>();
    const targeted = vi.spyOn(RefreshTransport.prototype, 'read');
    const page = harness({ fetch: async url => {
      if (String(url) === '/REST') return local.promise;
      if (String(url) === 'https://peer.test/nodes/Owner/REST/remote') return Response.json(bindings('Owner', 'Replacement'));
      return Response.json([{ node: 'Owner', address: 'https://peer.test/nodes/Owner/' }]);
    } });
    page.start([read('Owner')]);
    page.save();
    page.refresh.refresh();
    local.resolve(inventory());
    await advance(10_000);
    expect(page.refresh.scanning).toBe(false);
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(true);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['Replacement']);
    expect(targeted).not.toHaveBeenCalled();
  });

  it.each(['before submission', 'during lease'])('releases a targeted publication superseded by a save %s', async timing => {
    const targeted = vi.spyOn(RefreshTransport.prototype, 'read')
      .mockResolvedValueOnce(read('Owner', bindings('Owner', 'Stale')))
      .mockResolvedValueOnce(read('Owner', bindings('Owner', 'Saved')));
    const page = harness();
    page.start([read('Owner')]);
    page.holdLayout();
    // Re-entrant invalidation can happen before the abort listener is installed.
    if (timing === 'before submission') page.addresses.mockImplementationOnce(page.save);
    page.refresh.refresh(ownerKey);
    await advance(10);
    if (timing === 'during lease') {
      expect(page.publish).toHaveBeenCalledTimes(1);
      page.save();
    }
    await advance(REFRESH_REQUEST_SPACING_MS);
    expect(targeted).toHaveBeenCalledTimes(2);
    expect(page.applied).not.toHaveBeenCalled();
    page.releaseLayout();
    await advance(10);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['Saved']);
    expect(page.owner()?.checking).toBe(false);
  });

  it.each(['save', 'full reconfiguration'] as const)('rejects late health after %s and accepts fresh health', async cause => {
    const original = bindings('Owner', 'Start');
    const replacement = { ...original, actions: { ...original.actions, Extra: { node: 'Owner', action: 'Stop' } } };
    const late = deferred<unknown>();
    const stale = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'ResolutionFailure', bindingStateSeqNum: 10 } };
    const fresh = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 1 } };
    let value = original;
    vi.spyOn(RefreshTransport.prototype, 'read').mockImplementation(async () => read('Owner', value));
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockReturnValueOnce(late.promise).mockResolvedValue(fresh);
    const observe = vi.spyOn(OwnerHealth.prototype, 'observe');
    const page = harness({ health: true, fetch: async url => String(url) === '/REST' ? inventory('Owner') :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : value) });
    page.start([read('Owner', original)]);
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 10);
    expect(status).toHaveBeenCalledTimes(1);
    const oldSignal = status.mock.calls[0]![2];
    expect(oldSignal.aborted).toBe(false);

    value = replacement;
    if (cause === 'save') {
      page.save();
      expect(page.owner()).toMatchObject({ eligible: 0, samples: [] });
    } else {
      page.refresh.refresh();
      await advance(500);
      expect(page.refresh.scanning).toBe(false);
      expect(page.owner()).toMatchObject({ eligible: 2, samples: [] });
    }
    // Return a matching alias and endpoint despite cancellation, as if the
    // transport's completion was already queued when the old revision retired.
    late.resolve(stale);
    await advance(0);
    expect(observe).not.toHaveBeenCalledWith(ownerKey, 'action', stale, expect.any(Number));
    expect(page.owner()?.samples).toEqual([]);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 20);
    expect(page.owner()).toMatchObject({ eligible: 2, samples: [{ alias: 'Link', state: 'Wired', fault: false }] });
  });

  it('does not apply a pre-save full result queued behind a layout lease, and still finishes the pass', async () => {
    let endpoint = 'PreSave';
    const page = harness({ fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory('Owner', 'Other');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/Owner/REST/remote`: return Response.json(bindings('Owner', endpoint));
        case `${origin}/nodes/Other/REST/remote`: return Response.json(bindings('Other', 'Unrelated'));
        case `${origin}/nodes/Owner/REST/remote/schema`:
        case `${origin}/nodes/Other/REST/remote/schema`: return new Response(null, { status: 404 });
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([read('Owner', bindings('Owner', 'Startup')), read('Other')]);
    page.holdLayout();
    page.refresh.refresh();
    await advance(600);
    expect(endpoints(page.publish.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['PreSave']);
    expect(page.applied).not.toHaveBeenCalled();
    expect(page.refresh.scanning).toBe(true);

    endpoint = 'Saved';
    page.save();
    page.releaseLayout();
    await advance(500);
    const batches = page.applied.mock.calls.map(([batch]) => batch);
    expect.soft(endpoints(batches, 'Owner')).toEqual(['Saved']);
    expect.soft(endpoints(batches, 'Other')).toEqual(['Unrelated']);
    expect(page.refresh.scanning).toBe(false);
  });

  it('keeps full-refresh owner receipt times across a two-minute freeze behind a layout lease', async () => {
    const local = deferred<Response>();
    const schema = deferred<Response>();
    const peer = deferred<Response>();
    const page = harness({ fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory('Owner');
        case `${origin}/REST/nodeURLs`: return Response.json([{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }]);
        case `${origin}/nodes/Owner/REST/remote`: return local.promise;
        case `${origin}/nodes/Owner/REST/remote/schema`: return schema.promise;
        case 'https://peer.test/REST': return Response.json({});
        case 'https://peer.test/nodes/Peer/REST/remote': return peer.promise;
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([]);
    page.holdLayout();
    page.refresh.refresh();
    await advance(500);
    const readAt = Date.now();
    local.resolve(Response.json(bindings('Owner', 'Play')));
    await advance(200);
    const failedAt = Date.now();
    peer.resolve(new Response(null, { status: 503 }));
    // A later optional schema response is not a new owner inspection.
    schema.resolve(new Response(null, { status: 404 }));
    await advance(200);
    expect(page.publish.mock.lastCall?.[0].finish).toBe('complete');
    expect(page.applied).not.toHaveBeenCalled();
    page.freeze();
    await advance(120_000);
    page.resume();
    expect(page.owner()).toBeUndefined();
    page.releaseLayout();
    expect(page.refresh.scanning).toBe(false);
    expect.soft(page.owner()).toMatchObject({ lastConfirmedAt: readAt, lastAttempt: readAt, lastRead: readAt, unavailable: false });
    expect.soft(page.owner('Peer')).toMatchObject({ lastConfirmedAt: startTime, lastAttempt: failedAt, unavailable: true });
    expect(page.owner('Peer')?.lastRead).toBeUndefined();
  });

  it.each([
    ['targeted', 'local'], ['targeted', 'remote'], ['rolling', 'local'], ['rolling', 'remote']
  ] as const)('keeps the %s %s config receipt across an optional schema GET', async (mode, source) => {
    const config = deferred<Response>();
    const schema = deferred<Response>();
    const rolling = mode === 'rolling';
    const local = source === 'local';
    const name = local ? 'Owner' : 'Peer';
    const address = `${local ? origin : 'https://peer.test'}/nodes/${name}/`;
    const page = harness({ background: rolling, fetch: async input => {
      switch (String(input)) {
        case `${origin}/REST/nodeURLsForNode`: return Response.json([{ node: name, address }]);
        case `${address}REST/remote`: return config.promise;
        case `${address}REST/remote/schema`: return schema.promise;
        default: throw new Error(`Unexpected URL ${String(input)}`);
      }
    } });
    page.start(local ? [] : [read('Owner', bindings('Peer', 'Go'))], snapshot('Owner'));
    if (!rolling) page.refresh.refresh(key(name));
    await advance(rolling && !local ? REFRESH_REQUEST_SPACING_MS + 500 : 500);
    const readAt = Date.now();
    config.resolve(Response.json(bindings(name, 'Start')));
    await advance(rolling ? REFRESH_REQUEST_SPACING_MS : 900);
    expect(page.fetcher.mock.calls.map(([input]) => String(input))).toEqual([
      ...(local ? [] : [`${origin}/REST/nodeURLsForNode`]), `${address}REST/remote`, `${address}REST/remote/schema`
    ]);
    expect(page.publish).not.toHaveBeenCalled();
    schema.resolve(new Response(null, { status: 404 }));
    await advance(100);
    expect(page.owner(name)).toMatchObject({ lastConfirmedAt: readAt, lastAttempt: readAt, lastRead: readAt, unavailable: false });
  });

  it('keeps a targeted owner read at receipt when layout publication is deferred', async () => {
    const response = deferred<Response>();
    const page = harness({ fetch: async () => response.promise });
    page.start([read('Owner', bindings('Owner', 'Old'))]);
    page.holdLayout();
    page.refresh.refresh(ownerKey);
    await advance(500);
    const readAt = Date.now();
    response.resolve(Response.json(atRest));
    await advance(500);
    expect(page.publish).toHaveBeenCalledOnce();
    expect(page.owner()?.lastRead).toBe(startTime);
    page.releaseLayout();
    await advance(0);
    expect(page.owner()).toMatchObject({ lastConfirmedAt: readAt, lastAttempt: readAt, lastRead: readAt, unavailable: false });
  });

  it('freezes in-flight full discovery and resumes the same pass without publishing while hidden', async () => {
    const local = deferred<Response>();
    const page = harness({ fetch: async url => String(url) === '/REST' ? local.promise :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([]);
    page.refresh.refresh();
    await advance(50);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`]);
    page.freeze();
    page.publish.mockClear();
    page.changed.mockClear();
    local.resolve(inventory('Owner'));
    await advance(500);
    expect(page.publish).not.toHaveBeenCalled();
    expect(page.changed).not.toHaveBeenCalled();
    expect(page.fetcher).toHaveBeenCalledTimes(2);
    expect(page.refresh.scanning).toBe(true);

    page.resume();
    await advance(500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`, `${origin}/nodes/Owner/REST/remote`]);
    expect(page.applied.mock.calls.filter(([batch]) => batch.finish)).toHaveLength(1);
    expect(page.refresh.scanning).toBe(false);
    expect(page.owner()).toMatchObject({ name: 'Owner', presence: undefined, unavailable: false });
  });

  it('keeps an omitted card, marks it lost after two complete local polls, and clears the warning on recovery', async () => {
    let present = false;
    const page = harness({ background: true, fetch: async url => String(url) === '/REST' ? inventory(...(present ? ['Owner'] : [])) :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([read('Owner')]);
    await advance(65_000);
    expect(page.owner()).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime });
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(false);
    await advance(60_000);
    expect(page.owner()).toMatchObject({ presence: 'lost', lastConfirmedAt: startTime });

    present = true;
    await advance(65_000);
    expect(page.owner()?.presence).toBeUndefined();
    expect(page.owner()!.lastConfirmedAt).toBeGreaterThan(startTime);
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(true);
  });

  it('notifies diagnostics of the exact noncurrent keys removed by clearing presence', async () => {
    const page = harness({ background: true, fetch: async url => String(url) === '/REST' ? inventory('Current') : Response.json(
      String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([read('Owner'), read('Current')]);
    await advance(125_000);
    expect(page.owner()?.presence).toBe('lost');
    const current = page.owner('Current');
    expect(current).toBeDefined();
    page.changed.mockClear();
    const cleared = page.refresh.clearPresence();
    expect(page.owner()).toBeUndefined();
    expect(page.owner('Current')).toBe(current);
    expect(page.changed).toHaveBeenCalledExactlyOnceWith(new Set([ownerKey]));
    const repeated = page.refresh.clearPresence();
    expect(page.changed).toHaveBeenCalledTimes(1);
    expect(await Promise.all([cleared, repeated])).toEqual([true, true]);
  });

  it('counts a complete omission even if the remembered presence read settles later', async () => {
    const saved = deferred<ReadonlyMap<string, presenceStore.ConfirmedPresence>>();
    vi.spyOn(presenceStore, 'openRememberedPresenceStore').mockReturnValue({ read: () => saved.promise,
      checkpoint: async rows => rows, remove: async () => new Map() });
    const page = harness({ remember: true, fetch: async url => String(url) === '/REST' ? inventory() : Response.json([]) });
    page.refresh.remember(ownerKey, 'Owner');
    page.start([], snapshot(), 'pending');
    page.refresh.refresh();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(page.refresh.complete).toBe(true);
    expect(page.owner()?.lastConfirmedAt).toBeUndefined();

    saved.resolve(new Map([[ownerKey, { source: 'local', lastConfirmedAt: startTime - 1_000 }]]));
    await advance(0);
    expect.soft(page.owner()).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime - 1_000 });
    page.refresh.refresh();
    await advance(500);
    expect(page.owner()?.presence).toBe('lost');
  });

  it('updates freshness for an identical owner read without publishing another graph patch', async () => {
    const input = bindings('Owner', 'Start');
    const rollingRead = vi.spyOn(RefreshTransport.prototype, 'read').mockImplementation(async () => read('Owner', input));
    const page = harness();
    page.start([read('Owner', input)]);
    await advance(100);
    page.changed.mockClear();
    page.refresh.refresh(ownerKey);
    await advance(10);
    expect(rollingRead).toHaveBeenCalledTimes(1);
    expect(page.owner()).toMatchObject({ lastRead: startTime + 100, checking: false, unavailable: false });
    expect(page.changed).toHaveBeenCalledWith(new Set([ownerKey]));
    expect(page.publish).not.toHaveBeenCalled();
  });
});

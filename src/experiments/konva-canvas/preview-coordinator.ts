import type { NodelRemoteBindings } from '../../api/nodel-types';
import { isRecord } from '../../utils/records';
import {
  applyRemoteDiscovery, applyRemoteEnrichmentResult, buildLocalGraph, graphInputFromLocalSnapshot,
  localNodeKey, prepareRemoteOwnerInspection, type LocalGraph, type LocalGraphNode
} from './local-graph';
import { assertLocalInventoryMembership, readLocalInventory, type LocalSnapshot } from './local-snapshot';
import { createEnrichmentLimiter, startRemoteEnrichment, type RemoteEnrichmentBatch } from './remote-enrichment';
import { ownerFromName, type RemoteEnrichmentOwner } from './enrichment-transport';
import { addressSession } from './address-session';
import type { RememberedLayout } from './remembered-map-model';
import type { SessionCardPosition } from './session-layout';
import { RememberedScanEvidence, RememberedStartupRemoval, startRememberedScanStream } from './remembered-map-evidence';
import { ScanMembership, type ScanMembershipDisplayOutcome } from './scan-membership';
import { inspectionKeyForResult } from './topology-presentation';

type LiveRelease = 'show-now' | 'deadline' | 'priority-settled' | 'local-connected';
export type PreviewRelease = LiveRelease | 'cache-ready';
export type PreviewPaintSource = 'live' | 'cache';
export type PreviewDiscoveryOutcome = 'confirmed-empty' | 'unavailable' | 'incomplete' | 'settled';
type PreviewEmpty = 'confirmed' | 'unavailable' | 'incomplete' | false;

interface ReleaseLatch<Reason extends PreviewRelease = LiveRelease> {
  readonly releaseReason?: PreviewRelease | undefined;
  release(reason: Reason): void;
  onRelease(callback: () => void): () => void;
}

type Batch = RemoteEnrichmentBatch<LocalGraph>;
type SchedulerOptions = Parameters<typeof startRemoteEnrichment<LocalGraph>>[0];
export type PreviewScanStatus = Pick<Batch, 'inventory' | 'counts' | 'paused' | 'preview' | 'finish'>;
interface PreviewDiscoveryScope {
  readonly members: ScanMembership['members'];
  readonly localMembers: ScanMembership['localMembers'];
  readonly outcomes: ReadonlyMap<string, ScanMembershipDisplayOutcome>;
  readonly issues: Batch['results'];
}
interface PreviewPatchOptions { isCurrent(): boolean; applied?(): void }

export interface PreviewRenderer {
  /** Use the actual initial placement/framing constraints; do not lay out speculative scenes. */
  connected(graph: LocalGraph): boolean;
  mount(graph: LocalGraph, drawn: () => void): boolean;
  patch(batch: Batch, options?: PreviewPatchOptions): void;
  setRefreshMount?(mount: PreviewRefreshMount): void;
}

/** Validated historical tuples. Keys are localNodeKey(name), never routes or renderer IDs. */
export interface PreviewObservations {
  readonly cards: readonly { readonly key: string; readonly name: string; readonly lastSeenAt: number }[];
  readonly assignments: readonly { readonly ownerKey: string; readonly kind: 'action' | 'event'; readonly alias: string;
    readonly targetKey: string; readonly endpoint: string }[];
}

export interface PreviewCache {
  readonly observations?: PreviewObservations;
  readonly layout?: RememberedLayout;
}

/** An empty startup keeps its original handoff alive for the first usable refresh. */
export type PreviewRefreshMount = (install: (drawn: () => void, cache?: PreviewCache) => boolean) => boolean;

interface PreviewOptions extends Pick<SchedulerOptions, 'limiter' | 'timing' | 'measure' | 'readLocalInventory' | 'addresses' | 'priority'> {
  /** Reader capabilities and the one-shot bulk POST belong to exactly one pass. */
  createReaders?(this: void): NonNullable<SchedulerOptions['readers']>;
}

interface RememberedPreviewOptions extends PreviewOptions {
  /** Decode/validate before resolving. Missing or separately invalid sections may be omitted. */
  readCache(this: void, signal: AbortSignal): Promise<PreviewCache | undefined>;
  /** Capture owner evidence before the initial live handoff can consume it. */
  accepted?(this: void, graph: LocalGraph, batch: Batch): void;
  /** Startup-only permission needs membership and a fence behind deferred scene application. */
  startupRemoval?: { active(this: void): boolean; afterLayout(this: void, apply: () => void): void; invalidated?: AbortSignal };
}

/** Opt-in display adapter. The legacy renderer stays live-only until integrated. */
export interface RememberedPreviewRenderer extends Pick<PreviewRenderer, 'connected' | 'patch' | 'setRefreshMount'> {
  /** Initial layout may use an already available camera and union previous cards with live membership. */
  mountLive(graph: LocalGraph, drawn: () => void, cache?: PreviewCache): boolean;
  /** One provisional mount from observations, without a live graph or scheduler input. */
  mountCached(cache: PreviewCache & { readonly observations: PreviewObservations }, drawn: () => void): boolean;
  /** Diff the accepted live graph into existing shapes, including when the scan finished empty.
   * The graph already includes all batches through this status. Never replay those batches.
   * Check ownership on replay and acknowledge only after attaching the graph. */
  catchUp(graph: LocalGraph, status: PreviewScanStatus, options: Required<PreviewPatchOptions>): void;
  /** Add only missing history and pending placements in place; live evidence and mounted geometry win. */
  addHistory(history: { readonly observations?: PreviewObservations;
    readonly pendingCards?: ReadonlyMap<string, SessionCardPosition> }): void;
  /** Synchronously apply each subsequent batch to the handed-off live graph and update the scene.
   * Scheduler freeze can flush one final accepted batch; the view is responsible for pausing draws. */
  patch(batch: Batch, options?: PreviewPatchOptions): void;
}

export interface PreviewCallbacks {
  /** The session's renderer acknowledges a deferred startup/replacement final patch. */
  awaitStartupReplacement?: boolean;
  /** Make local save invalidation possible before the first progress frame. */
  startupLocals?(snapshot: LocalSnapshot): void;
  /** Reject a startup owner result superseded by a local save, without rejecting inventory membership. */
  acceptStartupOwner?(key: string): boolean;
  progress(graph: LocalGraph, batch: Batch, discoveryScope?: PreviewDiscoveryScope): void;
  painted(): void;
  settled(empty: PreviewEmpty): void;
  failed(): void;
  cacheFailed?(): void;
}

export interface RememberedPreviewCallbacks extends Omit<PreviewCallbacks, 'painted' | 'settled'> {
  painted(source: PreviewPaintSource): void;
  /** Display emptiness and the live scan outcome are independent when history is shown. */
  settled(empty: PreviewEmpty, liveOutcome: PreviewDiscoveryOutcome): void;
}

/** Local membership comes only from GET /REST, including promotions of already drawn advertisements. */
export function mergePreviewLocalInventory(graph: LocalGraph, snapshot: LocalSnapshot): LocalGraphNode[] {
  assertLocalInventoryMembership(snapshot);
  const changed: LocalGraphNode[] = [];
  for (const { name, readState, readFailure, localPathName } of graphInputFromLocalSnapshot(snapshot).locals) {
    const { id, key } = ownerFromName(name, localNodeKey(name));
    const incoming: LocalGraphNode = { id, key, name, origin: 'local', bindingsRead: readState,
      ...(readFailure ? { localReadFailure: readFailure } : {}), ...(localPathName ? { localPathName } : {}) };
    const node = graph.nodes.get(id);
    if (node) {
      Object.assign(node, incoming);
      delete node.lookupState;
      delete node.hostEvidence;
      changed.push(node);
    } else {
      graph.nodes.set(id, incoming);
      changed.push(incoming);
    }
  }
  graph.eligibleRemoteOwners = graph.eligibleRemoteOwners.filter(({ id }) => graph.nodes.get(id)?.origin !== 'local');
  return changed;
}

/** Both scan paths need explicit action and event maps before an omission can mean removal. */
export function preparePreviewOwnerInspection(owner: RemoteEnrichmentOwner, bindings: NodelRemoteBindings,
  inventory?: ReadonlyMap<string, LocalGraphNode>): ReturnType<typeof prepareRemoteOwnerInspection> {
  const actions = Object.hasOwn(bindings, 'actions') && isRecord(bindings.actions);
  const events = Object.hasOwn(bindings, 'events') && isRecord(bindings.events);
  if (!actions && !events) throw new Error('No binding sections in owner response');
  const result = prepareRemoteOwnerInspection(owner, bindings, inventory);
  if (actions && events) return result;
  const node = result.prepared.nodes.get(owner.id);
  if (node) node.bindingsRead = 'partial';
  return { ...result, outcome: 'partial' };
}

/** Keep pre-layout failure evidence identical to the live projection's status. */
export function applyPreviewOwnerResult(graph: LocalGraph, result: Batch['results'][number]) {
  const mutation = applyRemoteEnrichmentResult(graph, result);
  const node = graph.nodes.get(result.owner.id);
  if (!node) return mutation;
  if (result.outcome === 'partial' || result.outcome === 'cutoff') { node.inspectionKey = inspectionKeyForResult(result); return mutation; }
  if (result.outcome !== 'unsuccessful') { delete node.inspectionKey; return mutation; }
  node.inspectionKey = inspectionKeyForResult(result);
  if (result.reason === 'lookup-interrupted') { node.inspectionState = 'not-inspected'; node.lookupState = 'pending'; }
  else if (result.reason === 'lookup-invalid-data' || result.reason === 'lookup-limited') node.lookupState = 'invalid';
  else if (result.reason === 'lookup-timeout' || result.reason === 'lookup-transport') node.lookupState = 'failed';
  return mutation;
}

export function startLocalPreview(latch: ReleaseLatch, callbacks: PreviewCallbacks, options: PreviewOptions = {}) {
  return coordinatePreview<PreviewRenderer>(latch, {
    ...callbacks, painted: () => callbacks.painted(), settled: (empty) => callbacks.settled(empty)
  }, options);
}

/** The opt-in entry requires a latch that accepts an honest cache-ready release reason. */
export function startRememberedLocalPreview(latch: ReleaseLatch<PreviewRelease>, callbacks: RememberedPreviewCallbacks,
   { readCache, accepted, startupRemoval: publication, ...options }: RememberedPreviewOptions) {
  let scan = new RememberedScanEvidence();
  let next = startRememberedScanStream();
  const invalidated = publication?.invalidated;
  const stale = () => invalidated?.aborted ?? false;
  // Fuse the document's save revocation with the scan epoch, including for an
  // already-issued review or in-flight write. Neither signal controls reads.
  function guardStartupWrite<T extends { readonly signal?: AbortSignal; check(): boolean }>(guard: T): T {
    if (!invalidated || !guard.signal || guard.signal.aborted) return guard;
    const signal = AbortSignal.any([guard.signal, invalidated]);
    return { ...guard, signal, check: () => !signal.aborted && guard.check() };
  }
  // Consumers retain this handle across a transport restart, never the old permits.
  const reader: Pick<RememberedScanEvidence, 'eligibility' | 'permit' | 'invalidate' | 'hasAbsenceProof'> = {
    eligibility: key => {
      const eligibility = scan.eligibility(key);
      return eligibility === 'eligible' && stale() ? 'incomplete' : eligibility;
    },
    permit(key) {
      if (stale()) return;
      const permit = scan.permit(key);
      return permit && guardStartupWrite(permit);
    },
    invalidate: () => scan.invalidate(),
    get hasAbsenceProof() { return !stale() && scan.hasAbsenceProof; }
  };
  const startupRemoval = publication && new RememberedStartupRemoval(reader, publication.active);
  const run = coordinatePreview<RememberedPreviewRenderer>(latch, callbacks, options, { readCache, releaseCache: () => latch.release('cache-ready'),
    accepted(graph, batch) {
      const cursor = next();
      if (startupRemoval && batch.finish === 'complete' && !batch.paused) {
        startupRemoval.accept(batch, () => scan.update(graph, batch, cursor));
      } else {
        startupRemoval?.accept(batch);
        scan.update(graph, batch, cursor);
      }
      accepted?.(graph, batch);
    },
    suspend(paused) {
      scan.setSuspended(paused);
      startupRemoval?.setSuspended(paused);
    },
    restart() {
      scan.invalidate();
      scan = new RememberedScanEvidence();
      next = startRememberedScanStream();
    },
    ...(startupRemoval && publication ? { removal: { evidence: startupRemoval, afterLayout: publication.afterLayout } } : {})
  });
  const startupScan = startupRemoval && publication ? {
    eligibility: (key: string) => reader.eligibility(key),
    permit: (key: string) => reader.permit(key),
    stale,
    protected: (key: string) => startupRemoval.protected(key),
    decision: (key: string) => stale() ? 'waiting' as const : startupRemoval.decision(key),
    guard: () => guardStartupWrite(startupRemoval.guard()),
    subscribe(listener: () => void) {
      const stop = startupRemoval.subscribe(() => { if (!stale()) listener(); });
      const changed = () => { if (publication.active()) listener(); };
      invalidated?.addEventListener('abort', changed, { once: true, signal: run.signal });
      return () => { stop(); invalidated?.removeEventListener('abort', changed); };
    }
  } : undefined;
  return Object.assign(run, { scan: reader, startupRemoval: startupScan });
}

/** Keep exactly one live-only accepted model. Its synchronous writer transfers from
 * the coordinator to renderer.patch after mountLive (or legacy mount) or catchUp.
 * A remembered renderer keeps history in a separate display overlay throughout. */
function coordinatePreview<View extends PreviewRenderer | RememberedPreviewRenderer>(latch: ReleaseLatch,
  callbacks: RememberedPreviewCallbacks, schedulerOptions: PreviewOptions,
  rememberedStartup?: Pick<RememberedPreviewOptions, 'readCache'> & { releaseCache(): void;
    accepted(graph: LocalGraph, batch: Batch): void; suspend(paused: boolean): void; restart(): void;
    removal?: { evidence: RememberedStartupRemoval; afterLayout(apply: () => void): void } }) {
  const controller = new AbortController();
  const removal = rememberedStartup?.removal;
  let graph = buildLocalGraph({ locals: [] });
  let renderer: PreviewRenderer | RememberedPreviewRenderer | undefined;
  let mounted: PreviewPaintSource | undefined;
  let mounting = false;
  // During handoff, patches queue behind catchUp but the graph is not yet part
  // of the retained scene. Only an applied graph can survive a transport restart.
  let liveOwner: 'coordinator' | 'handoff' | 'renderer' = 'coordinator';
  let drawReady = false;
  let painted = false;
  let settled = false;
  let frozen = false;
  let last: PreviewScanStatus | undefined;
  let lastDiscoveryScope: PreviewDiscoveryScope | undefined;
  let pendingTerminalApply: Batch | undefined;
  let cache: PreviewCache | undefined;
  let cacheFailed = false;
  const limiter = schedulerOptions.limiter ?? (schedulerOptions.timing && createEnrichmentLimiter(schedulerOptions.timing));
  let restart = false;
  // A completed pass may be revoked without launching a replacement.
  let runRevoked = false;
  let outstanding = 0;
  let resolveIdle!: () => void;
  const idle = new Promise<void>(resolve => { resolveIdle = resolve; });

  function fail() {
    if (controller.signal.aborted) return;
    cancel();
    callbacks.failed();
  }

  function settle() {
    // Never announce an empty canvas while usable history is mounting or waiting for a renderer.
    // A pending read alone is not usable history and must not delay terminal live-only states.
    if (controller.signal.aborted || frozen || liveOwner === 'handoff' || pendingTerminalApply || !last?.finish || mounting ||
      (!painted && (mounted || graph.nodes.size || cache?.observations?.cards.length))) return;
    if (renderer) removal?.evidence.publish(apply => removal.afterLayout(() => {
      try { apply(); } catch { fail(); }
    }));
    if (settled) return;
    settled = true;
    const { inventory: { local, state }, counts } = last;
    const noLiveNodes = graph.nodes.size === 0;
    const liveOutcome = noLiveNodes && local === 'unknown' && state === 'failed' ? 'unavailable'
      : local !== 'known' || state !== 'complete' || counts.pending || counts.partial || counts.unsuccessful ? 'incomplete'
        : noLiveNodes ? 'confirmed-empty' : 'settled';
    const empty = mounted || !noLiveNodes ? false : liveOutcome === 'confirmed-empty' ? 'confirmed'
      : liveOutcome === 'unavailable' ? 'unavailable' : 'incomplete';
    callbacks.settled(empty, liveOutcome);
  }

  function publishPaint() {
    if (controller.signal.aborted || frozen || !mounted || mounting || painted || !drawReady) return;
    painted = true;
    callbacks.painted(mounted);
  }

  function drawn() {
    if (controller.signal.aborted) return;
    drawReady = true;
    try { publishPaint(); settle(); }
    catch { fail(); }
  }

  function mountFirst(source: PreviewPaintSource, install: () => boolean): boolean {
    mounting = true;
    try {
      if (!install()) { fail(); return false; }
      mounted = source;
      if (source === 'live') liveOwner = 'renderer';
      return true;
    } finally { mounting = false; }
  }

  const mountRefreshed: PreviewRefreshMount = install => {
    // The renderer resumes before the preview, and can publish a queued cut
    // during that handoff. Paint/history delivery still observes our freeze.
    if (controller.signal.aborted || mounting || mounted || !renderer) return false;
    try {
      if (!mountFirst('live', () => install(drawn, cache))) return false;
      // The normal post-mount path applies any cache that arrived before this
      // cut. Later cache readback follows that same path without a remount.
      present();
      settle();
      return !controller.signal.aborted;
    } catch { fail(); return false; }
  };

  function present() {
    if (controller.signal.aborted || frozen || mounting || !latch.releaseReason || !renderer) return;
    const view = renderer;
    try {
      if (!mounted) {
        const initialCache = cache;
        const observations = initialCache?.observations;
        // If both sources are usable at the first mount decision, paint live with initial restore.
        if (graph.nodes.size) {
          cache = undefined;
          if (!mountFirst('live', () => 'mountLive' in view ? view.mountLive(graph, drawn, initialCache) : view.mount(graph, drawn))) return;
        } else if ('mountLive' in view && observations?.cards.length) {
          cache = undefined;
          if (!mountFirst('cache', () => view.mountCached({ ...initialCache, observations }, drawn))) return;
        }
      }
      if (controller.signal.aborted || frozen || !mounted) return;
      if ('mountLive' in view && liveOwner === 'coordinator' && !runRevoked && last && (graph.nodes.size || last.finish)) {
        const pass = run;
        liveOwner = 'handoff';
        const isCurrent = () => liveOwner === 'handoff' && currentPass(pass);
        let returned = false;
        view.catchUp(graph, last, { isCurrent, applied() {
          if (!isCurrent()) return;
          liveOwner = 'renderer';
          // Synchronous application still owes this batch's progress callback.
          if (returned) try { settle(); } catch { fail(); }
        } });
        returned = true;
      }
      if (controller.signal.aborted || frozen) return;
      if ('mountLive' in view && cache) {
        const { observations, layout } = cache;
        cache = undefined;
        if (observations?.cards.length || layout?.cards.size) {
          view.addHistory({ ...(observations ? { observations } : {}), ...(layout ? { pendingCards: layout.cards } : {}) });
        }
      }
      publishPaint();
    } catch { fail(); }
  }

  function evaluate() {
    if (controller.signal.aborted || latch.releaseReason || frozen) return;
    if (rememberedStartup && renderer && 'mountCached' in renderer && cache?.observations?.cards.length) rememberedStartup.releaseCache();
    else if (!last) return;
    else if (last.preview?.prioritySettled || last.finish) latch.release('priority-settled');
    else if (last.inventory.state === 'pending' && last.preview?.localPrioritySettled && renderer?.connected(graph)) {
      latch.release('local-connected');
    }
  }

  const unsubscribe = latch.onRelease(present);

  function reportProgress(batch: Batch) {
    if (lastDiscoveryScope) callbacks.progress(graph, batch, lastDiscoveryScope);
    else callbacks.progress(graph, batch);
  }

  function currentPass(pass: ReturnType<typeof launch>) {
    return !controller.signal.aborted && !runRevoked && pass === run;
  }

  function launch(): ReturnType<typeof startRemoteEnrichment<LocalGraph>> {
    const withheld = { pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0,
      unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 };
    // Only a mounted scene must survive a restart. Its old local cards must
    // not suppress follow-ups: this scheduler knows its own fresh local keys.
    const replace = liveOwner === 'renderer';
    const inventory = replace ? new Map<string, LocalGraphNode>() : graph.nodes;
    // A reconnect keeps the mounted graph, including cards from the cancelled
    // pass. Project fresh accepted deltas for Discovery only, never for routing,
    // scheduling, removal or scene publication.
    const discoveryMembership = replace ? new ScanMembership() : undefined;

    function acceptedBatch(batch: Batch): Batch {
      const accepted = callbacks.acceptStartupOwner ? batch.results.filter(result => {
        if (callbacks.acceptStartupOwner?.(result.owner.key)) return true;
        withheld.pending += 1;
        if (result.outcome !== 'cutoff') withheld[result.outcome] += 1;
        if (result.outcome === 'unsuccessful') switch (result.reason) {
          case 'transport': case 'timeout': withheld.unreachable += 1; break;
          case 'invalid-data': case 'prepare-failed': withheld.invalid += 1; break;
          case 'no-route': withheld.noRoute += 1; break;
          case 'policy-blocked': withheld.unresolved += 1; break;
          default: withheld.lookupFailed += 1;
        }
        return false;
      }) : batch.results;
      if (!withheld.pending) return batch;
      // Keep admissions and scheduler finish, but withhold the obsolete outcomes.
      // Those owners remain unconfirmed for this scan, so it cannot certify absence.
      const counts = { ...batch.counts };
      for (const key of Object.keys(withheld) as (keyof typeof withheld)[]) {
        counts[key] += key === 'pending' ? withheld[key] : -withheld[key];
      }
      return { ...batch, results: accepted, counts };
    }

    const { createReaders, ...settings } = schedulerOptions;
    const pass = startRemoteEnrichment<LocalGraph>({
      owners: [], readLocalInventory, ...settings, ...(limiter ? { limiter } : {}), signal: controller.signal,
      ...(createReaders ? { readers: createReaders() } : {}),
      localInventoryAccepted(snapshot) {
        try { callbacks.startupLocals?.(snapshot); } catch { fail(); }
      },
      prepare: (owner, bindings, follow) => preparePreviewOwnerInspection(owner, bindings, follow ? inventory : undefined),
      apply(incoming) {
        if (controller.signal.aborted) return;
        try {
          const batch = acceptedBatch(incoming);
          if (controller.signal.aborted) return;
          last = {
            inventory: batch.inventory, counts: batch.counts, paused: batch.paused,
            ...(batch.preview ? { preview: batch.preview } : {}), ...(batch.finish ? { finish: batch.finish } : {})
          };
          if (discoveryMembership) {
            discoveryMembership.accept(batch);
            lastDiscoveryScope = { members: discoveryMembership.members, localMembers: discoveryMembership.localMembers,
              outcomes: discoveryMembership.presentationOutcomes, issues: discoveryMembership.issues };
          }
          let progressDelivered = false;
          if (liveOwner !== 'coordinator') {
            const patch = { ...batch, ...(replace ? { refresh: true } : {}) };
            const waitForApplied = batch.finish && (callbacks.awaitStartupReplacement || (replace && removal));
            if (waitForApplied) pendingTerminalApply = batch;
            renderer!.patch(patch, { isCurrent: () => {
              if (!currentPass(pass)) return false;
              const addresses = batch[addressSession];
              if (addresses) patch.results = batch.results.filter(result => addresses.accepts(result));
              return true;
            }, ...(waitForApplied ? { applied() {
              if (pendingTerminalApply !== batch || !currentPass(pass)) return;
              pendingTerminalApply = undefined;
              // Do not report settlement ahead of the synchronous progress
              // callback that supplies this inventory to TopologyRefresh.
              if (progressDelivered) try { settle(); } catch { fail(); }
            } } : {}) });
          } else {
            if (batch.localSnapshot) mergePreviewLocalInventory(graph, batch.localSnapshot);
            for (const discovery of batch.discoveries) applyRemoteDiscovery(graph, discovery);
            for (const result of batch.results) applyPreviewOwnerResult(graph, result);
          }
          rememberedStartup?.accepted(graph, batch);
          evaluate();
          present();
          if (!controller.signal.aborted) reportProgress(batch);
          progressDelivered = true;
          settle();
        } catch { fail(); }
      }
    });
    outstanding++;
    void pass.idle.then(() => {
      outstanding--;
      if (!outstanding && !restart) resolveIdle();
    });
    return pass;
  }
  let run = launch();

  function publishCacheFailure() {
    if (controller.signal.aborted || frozen || !cacheFailed) return;
    cacheFailed = false;
    callbacks.cacheFailed?.();
  }

  function cacheError() {
    if (controller.signal.aborted) return;
    cacheFailed = true;
    publishCacheFailure();
  }

  if (rememberedStartup) {
    try {
      void rememberedStartup.readCache(controller.signal).then((value) => {
        if (controller.signal.aborted) return;
        cache = value;
        try { evaluate(); present(); settle(); }
        catch { fail(); }
      }, cacheError);
    } catch { cacheError(); }
  }

  function cancel() {
    if (controller.signal.aborted) return;
    restart = false;
    controller.abort();
    if (!outstanding) resolveIdle();
    rememberedStartup?.suspend(true);
    removal?.evidence.invalidate();
    unsubscribe();
    cache = undefined;
  }

  return {
    signal: controller.signal,
    get mounted() { return mounted !== undefined; },
    attach(view: View) {
      if (controller.signal.aborted || renderer) return;
      renderer = view;
      view.setRefreshMount?.(mountRefreshed);
      evaluate();
      present();
      if (last && !controller.signal.aborted) reportProgress({ ...last, discoveries: [], results: [] });
      settle();
    },
    freeze() { frozen = true; rememberedStartup?.suspend(true); run.freeze(); },
    offline() {
      if (controller.signal.aborted || runRevoked) return false;
      runRevoked = true;
      frozen = true;
      rememberedStartup?.suspend(true);
      // Cancellation revokes even a completed scan's live navigation view.
      // Only an unfinished or not-yet-applied scan needs another pass;
      // visibility alone never does.
      restart = !last?.finish || liveOwner === 'handoff' || !!pendingTerminalApply || !!removal?.evidence.awaitingPublication;
      removal?.evidence.invalidate();
      run.cancel();
      if (restart) {
        settled = false;
        last = undefined;
        lastDiscoveryScope = undefined;
        pendingTerminalApply = undefined;
        rememberedStartup?.restart();
        if (liveOwner !== 'renderer') {
          liveOwner = 'coordinator';
          graph = buildLocalGraph({ locals: [] });
        }
      } else if (removal) rememberedStartup?.restart(); // Strict permits must not revive after a cancelled transport.
      return restart;
    },
    resume() {
      if (controller.signal.aborted) return;
      frozen = false;
      if (restart) {
        restart = false;
        run = launch();
        runRevoked = false;
      } else run.resume();
      if (!controller.signal.aborted) rememberedStartup?.suspend(false);
      evaluate();
      present();
      publishCacheFailure();
      settle();
    },
    cancel,
    fail,
    idle
  };
}

import {
  applyRemoteDiscovery, applyRemoteEnrichmentResult, buildLocalGraph, graphInputFromLocalSnapshot,
  localNodeKey, prepareRemoteOwnerInspection, type LocalGraph, type LocalGraphNode
} from './local-graph';
import { assertLocalInventoryMembership, readLocalInventory, type LocalSnapshot } from './local-snapshot';
import { startRemoteEnrichment, type RemoteEnrichmentBatch } from './remote-enrichment';
import { ownerFromName } from './enrichment-transport';
import type { SessionCamera, SessionCardPosition } from './session-layout';
import { RememberedScanEvidence, startRememberedScanStream } from './remembered-map-evidence';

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

export interface PreviewRenderer {
  /** Use the actual initial placement/framing constraints; do not lay out speculative scenes. */
  connected(graph: LocalGraph): boolean;
  mount(graph: LocalGraph, drawn: () => void): boolean;
  patch(batch: Batch): void;
}

/** Validated historical tuples. Keys are localNodeKey(name), never routes or renderer IDs. */
export interface PreviewObservations {
  readonly cards: readonly { readonly key: string; readonly name: string; readonly lastSeenAt: number }[];
  readonly assignments: readonly { readonly ownerKey: string; readonly kind: 'action' | 'event'; readonly alias: string;
    readonly targetKey: string; readonly endpoint: string }[];
}

export interface PreviewCache {
  readonly observations?: PreviewObservations;
  readonly layout?: {
    readonly cards: ReadonlyMap<string, SessionCardPosition>;
    readonly camera?: SessionCamera;
  };
}

type PreviewOptions = Pick<SchedulerOptions, 'limiter' | 'timing' | 'readers' | 'measure' | 'readLocalInventory'>;

interface RememberedPreviewOptions extends PreviewOptions {
  /** Decode/validate before resolving. Missing or separately invalid sections may be omitted. */
  readCache(this: void, signal: AbortSignal): Promise<PreviewCache | undefined>;
  /** Capture owner evidence before the initial live handoff can consume it. */
  accepted?(this: void, graph: LocalGraph, batch: Batch): void;
}

/** Opt-in display adapter. The legacy renderer stays live-only until integrated. */
export interface RememberedPreviewRenderer extends Pick<PreviewRenderer, 'connected' | 'patch'> {
  /** Initial layout may use an already available camera and union previous cards with live membership. */
  mountLive(graph: LocalGraph, drawn: () => void, cache?: PreviewCache): boolean;
  /** One provisional mount from observations, without a live graph or scheduler input. */
  mountCached(cache: PreviewCache & { readonly observations: PreviewObservations }, drawn: () => void): boolean;
  /** Diff the accepted live graph into existing shapes, including when the scan finished empty.
   * The graph already includes all batches through this status. Never replay those batches. */
  catchUp(graph: LocalGraph, status: PreviewScanStatus): void;
  /** Add only missing history and pending placements in place; live evidence and mounted geometry win. */
  addHistory(history: { readonly observations?: PreviewObservations;
    readonly pendingCards?: ReadonlyMap<string, SessionCardPosition> }): void;
  /** Synchronously apply each subsequent batch to the handed-off live graph and update the scene.
   * Scheduler freeze can flush one final accepted batch; the view is responsible for pausing draws. */
  patch(batch: Batch): void;
}

export interface PreviewCallbacks {
  progress(graph: LocalGraph, batch: Batch): void;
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

/** Keep pre-layout failure evidence identical to the live projection's status. */
export function applyPreviewOwnerResult(graph: LocalGraph, result: Batch['results'][number]) {
  const mutation = applyRemoteEnrichmentResult(graph, result);
  const node = graph.nodes.get(result.owner.id);
  if (!node) return mutation;
  if (result.outcome === 'partial') { node.displayFailure = 'Bindings partially loaded'; return mutation; }
  if (result.outcome === 'cutoff') { node.displayFailure = 'Inspection stopped at cutoff'; return mutation; }
  if (result.outcome !== 'unsuccessful') { delete node.displayFailure; return mutation; }
  switch (result.reason) {
    case 'lookup-interrupted':
      node.inspectionState = 'not-inspected'; node.lookupState = 'pending'; node.displayFailure = 'Not inspected'; break;
    case 'lookup-invalid-data': case 'lookup-limited':
      node.lookupState = 'invalid'; node.displayFailure = 'Invalid discovery response'; break;
    case 'lookup-timeout': case 'lookup-transport': node.lookupState = 'failed'; node.displayFailure = 'Lookup failed'; break;
    case 'no-route': node.displayFailure = 'No advertised route'; break;
    case 'prepare-failed': case 'invalid-data': node.displayFailure = 'Invalid response'; break;
    case 'transport': case 'timeout': node.displayFailure = 'Unreachable'; break;
    case 'policy-blocked':
      node.displayFailure = result.issues.includes('identity-conflict') ? 'Identity unresolved' : 'Remote route blocked';
      break;
  }
  return mutation;
}

export function startLocalPreview(latch: ReleaseLatch, callbacks: PreviewCallbacks, options: PreviewOptions = {}) {
  return coordinatePreview<PreviewRenderer>(latch, {
    ...callbacks, painted: () => callbacks.painted(), settled: (empty) => callbacks.settled(empty)
  }, options);
}

/** The opt-in entry requires a latch that accepts an honest cache-ready release reason. */
export function startRememberedLocalPreview(latch: ReleaseLatch<PreviewRelease>, callbacks: RememberedPreviewCallbacks,
  { readCache, accepted, ...options }: RememberedPreviewOptions) {
  const scan = new RememberedScanEvidence();
  const next = startRememberedScanStream();
  const run = coordinatePreview<RememberedPreviewRenderer>(latch, callbacks, options, { readCache, releaseCache: () => latch.release('cache-ready'),
    accepted: (graph, batch) => { scan.update(graph, batch, next()); accepted?.(graph, batch); }, suspend: (paused) => scan.setSuspended(paused) });
  const reader: Pick<RememberedScanEvidence, 'eligibility' | 'permit'> = scan;
  return Object.assign(run, { scan: reader });
}

/** Keep exactly one live-only accepted model. Its synchronous writer transfers from
 * the coordinator to renderer.patch after mountLive (or legacy mount) or catchUp.
 * A remembered renderer keeps history in a separate display overlay throughout. */
function coordinatePreview<View extends PreviewRenderer | RememberedPreviewRenderer>(latch: ReleaseLatch,
  callbacks: RememberedPreviewCallbacks, schedulerOptions: PreviewOptions,
  rememberedStartup?: Pick<RememberedPreviewOptions, 'readCache'> & { releaseCache(): void;
    accepted(graph: LocalGraph, batch: Batch): void; suspend(paused: boolean): void }) {
  const controller = new AbortController();
  const graph = buildLocalGraph({ locals: [] });
  let renderer: PreviewRenderer | RememberedPreviewRenderer | undefined;
  let mounted: PreviewPaintSource | undefined;
  let mounting = false;
  let liveOwnedByRenderer = false;
  let drawReady = false;
  let painted = false;
  let settled = false;
  let frozen = false;
  let last: PreviewScanStatus | undefined;
  let cache: PreviewCache | undefined;
  let cacheFailed = false;

  function fail() {
    if (controller.signal.aborted) return;
    cancel();
    callbacks.failed();
  }

  function settle() {
    // Never announce an empty canvas while usable history is mounting or waiting for a renderer.
    // A pending read alone is not usable history and must not delay terminal live-only states.
    if (controller.signal.aborted || frozen || settled || !last?.finish || mounting ||
      (!painted && (mounted || graph.nodes.size || cache?.observations?.cards.length))) return;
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
          mounting = true;
          const installed = 'mountLive' in view ? view.mountLive(graph, drawn, initialCache) : view.mount(graph, drawn);
          mounting = false;
          if (!installed) { fail(); return; }
          mounted = 'live';
          liveOwnedByRenderer = true;
        } else if ('mountLive' in view && observations?.cards.length) {
          cache = undefined;
          mounting = true;
          const installed = view.mountCached({ ...initialCache, observations }, drawn);
          mounting = false;
          if (!installed) { fail(); return; }
          mounted = 'cache';
        }
      }
      if (controller.signal.aborted || frozen || !mounted) return;
      if ('mountLive' in view && !liveOwnedByRenderer && last && (graph.nodes.size || last.finish)) {
        liveOwnedByRenderer = true;
        view.catchUp(graph, last);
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

  const run = startRemoteEnrichment({
    owners: [], readLocalInventory, ...schedulerOptions, signal: controller.signal,
    prepare: (owner, bindings, follow) => prepareRemoteOwnerInspection(owner, bindings, follow ? graph.nodes : undefined),
    apply(batch) {
      if (controller.signal.aborted) return;
      try {
        last = {
          inventory: batch.inventory, counts: batch.counts, paused: batch.paused,
          ...(batch.preview ? { preview: batch.preview } : {}), ...(batch.finish ? { finish: batch.finish } : {})
        };
        if (liveOwnedByRenderer) renderer!.patch(batch);
        else {
          if (batch.localSnapshot) mergePreviewLocalInventory(graph, batch.localSnapshot);
          for (const discovery of batch.discoveries) applyRemoteDiscovery(graph, discovery);
          for (const result of batch.results) applyPreviewOwnerResult(graph, result);
        }
        rememberedStartup?.accepted(graph, batch);
        evaluate();
        present();
        if (!controller.signal.aborted) callbacks.progress(graph, batch);
        settle();
      } catch { fail(); }
    }
  });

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
    controller.abort();
    rememberedStartup?.suspend(true);
    unsubscribe();
    cache = undefined;
  }

  return {
    signal: controller.signal,
    get mounted() { return mounted !== undefined; },
    attach(view: View) {
      if (controller.signal.aborted || renderer) return;
      renderer = view;
      evaluate();
      present();
      if (last && !controller.signal.aborted) callbacks.progress(graph, { ...last, discoveries: [], results: [] });
      settle();
    },
    freeze() { frozen = true; rememberedStartup?.suspend(true); run.freeze(); },
    resume() {
      if (controller.signal.aborted) return;
      frozen = false;
      run.resume();
      if (!controller.signal.aborted) rememberedStartup?.suspend(false);
      evaluate();
      present();
      publishCacheFailure();
      settle();
    },
    cancel,
    fail,
    idle: run.idle
  };
}

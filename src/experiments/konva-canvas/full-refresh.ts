import { getPageEnrichmentLimiter } from './enrichment-limiter';
import type { AddressSession } from './address-session';
import { applyRemoteDiscovery, buildLocalGraph, type LocalGraph } from './local-graph';
import { readLocalInventory } from './local-snapshot';
import { applyPreviewOwnerResult, mergePreviewLocalInventory, preparePreviewOwnerInspection } from './preview-coordinator';
import { RememberedScanEvidence, startRememberedScanStream } from './remembered-map-evidence';
import { startRemoteEnrichment, type RemoteEnrichmentBatch } from './remote-enrichment';

/** One independent scan. The caller reconciles raw results into the mounted scene; this graph is only scan evidence. */
export function startFullRefresh(win: Window, signal: AbortSignal,
  deliver: (graph: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>, evidence: RememberedScanEvidence) => void,
  addresses?: AddressSession, inView?: (key: string) => boolean) {
  const graph = buildLocalGraph({ locals: [] });
  const evidence = new RememberedScanEvidence();
  const next = startRememberedScanStream();
  const controller = new AbortController();

  function cancel() {
    if (controller.signal.aborted) return;
    signal.removeEventListener('abort', cancel);
    controller.abort();
    evidence.invalidate();
  }

  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });

  const run = startRemoteEnrichment({
    owners: [], readLocalInventory, limiter: getPageEnrichmentLimiter(win), signal: controller.signal,
    priority: owner => inView?.(owner.key) ?? false,
    ...(addresses ? { addresses } : {}),
    prepare: (owner, bindings, follow) => preparePreviewOwnerInspection(owner, bindings, follow ? graph.nodes : undefined),
    apply(batch) {
      if (controller.signal.aborted) return;
      try {
        if (batch.localSnapshot) mergePreviewLocalInventory(graph, batch.localSnapshot);
        for (const discovery of batch.discoveries) applyRemoteDiscovery(graph, discovery);
        for (const result of batch.results) applyPreviewOwnerResult(graph, result);
        evidence.update(graph, batch, next());
        if (!controller.signal.aborted) deliver(graph, batch, evidence);
      } catch (error) {
        cancel();
        throw error;
      }
    }
  });

  return {
    freeze() { if (!controller.signal.aborted) { evidence.setSuspended(true); run.freeze(); } },
    resume() { if (!controller.signal.aborted) { run.resume(); evidence.setSuspended(false); } },
    cancel
  };
}

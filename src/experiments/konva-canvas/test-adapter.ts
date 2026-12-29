import { mountGraph, wireRoutingStatus, observeCardMovement, canReplayCardMovement, replayCardMovement, resizeCardPorts } from './main';
import { fixtureEdges, fixtureNodes } from './demo';

export { wireRoutingStatus, observeCardMovement, canReplayCardMovement, replayCardMovement, resizeCardPorts };

/** Standalone browser-test seam; never imported by the hosted renderer. */
export function mountSynthetic(active = () => true): boolean {
  return mountGraph([...fixtureNodes], [...fixtureEdges], active);
}

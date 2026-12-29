import { routeFingerprintInput, type RememberedRouteIdentity } from './remembered-map-model';
import { sha256Hex } from './sha256';

export { sha256Hex } from './sha256';

export async function portableRouteFingerprint(identity: RememberedRouteIdentity): Promise<string> {
  return `sha256:${await sha256Hex(new TextEncoder().encode(routeFingerprintInput(identity)))}`;
}

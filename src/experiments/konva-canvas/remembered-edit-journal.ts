import { decodeRememberedCamera, decodeRememberedPosition, isRememberedKey, type RememberedLayout } from './remembered-map-model';
import type { SessionCardPosition } from './session-layout';

const ROW_LIMIT = 256;
const BYTE_LIMIT = 128 * 1024;
const MAX_AGE_MS = 10 * 60 * 1000;
const keyFor = (pathname: string) => `nodel.topology-canvas.pending-edits.v1:${pathname}`;
const sized = (raw: string) => raw.length <= BYTE_LIMIT && new TextEncoder().encode(raw).byteLength <= BYTE_LIMIT;
function encode(revision: number, edits: RememberedLayout): string | undefined {
  if (edits.cards.size > ROW_LIMIT) return;
  const raw = JSON.stringify({ revision, time: Date.now(), positions: [...edits.cards], camera: edits.camera });
  return sized(raw) ? raw : undefined;
}

export function fitsRememberedEditJournal(revision: number, edits: RememberedLayout): boolean {
  return encode(revision, edits) !== undefined;
}

/** A bounded reload bridge, not another copy of the map. The IndexedDB CAS
 * revision must still match before an interrupted edit can be replayed. */
export class RememberedEditJournal {
  private readonly key = keyFor(location.pathname);
  private replay: string | null = null;

  constructor() {
    try {
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      // Session storage can be cloned by an opener. Never replay cloned data on a new navigation.
      if (navigation?.type === 'reload' || navigation?.type === 'back_forward') this.replay = sessionStorage.getItem(this.key);
      else this.clear();
    } catch { /* A disabled journal does not stop IndexedDB persistence. */ }
  }

  recover(revision: number): RememberedLayout | undefined {
    const raw = this.replay;
    this.replay = null;
    if (!raw) return;
    if (sized(raw)) {
      try {
        const envelope = JSON.parse(raw) as { revision?: unknown; time?: unknown; positions?: unknown; camera?: unknown };
        const { time, revision: base, positions, camera: rawCamera } = envelope;
        if (base === revision && typeof time === 'number' && Number.isSafeInteger(time) && time <= Date.now() && Date.now() - time <= MAX_AGE_MS &&
            Array.isArray(positions) && positions.length <= ROW_LIMIT) {
          const cards = new Map<string, SessionCardPosition>();
          for (const row of positions as unknown[]) {
            if (!Array.isArray(row) || row.length !== 2 || !isRememberedKey(row[0]) || cards.has(row[0])) throw new Error('Invalid journal row');
            const position = decodeRememberedPosition(row[1]);
            if (!position) throw new Error('Invalid journal position');
            cards.set(row[0], position);
          }
          const camera = rawCamera === undefined ? undefined : decodeRememberedCamera(rawCamera);
          if (rawCamera !== undefined && !camera) throw new Error('Invalid journal camera');
          return { cards, ...(camera ? { camera } : {}) };
        }
      } catch { /* Unverifiable edits never supersede durable state. */ }
    }
    this.clear();
    return undefined;
  }

  checkpoint(revision: number, edits: RememberedLayout): 'protected' | 'oversized' | 'unavailable' {
    if (!edits.cards.size && edits.camera === undefined) { this.clear(); return 'protected'; }
    const raw = encode(revision, edits);
    try {
      if (raw !== undefined) { sessionStorage.setItem(this.key, raw); return 'protected'; }
    } catch { /* Storage denied and quota exceeded have the same fallback. */ }
    this.clear();
    return raw === undefined ? 'oversized' : 'unavailable';
  }

  clear(): void {
    try { sessionStorage.removeItem(this.key); } catch { /* Best effort; a stale revision still cannot replay. */ }
  }
}

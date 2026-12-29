import type { LayoutPolicy } from './layout-proposal';

const key = () => `nodel.konva.layout-policy.v1:${location.origin}${location.pathname}`;
const valid = (value: unknown): value is LayoutPolicy => value === 'automatic' || value === 'directional' || value === 'balanced';

function storage(): Storage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
}

export function readLayoutPolicy(store: Pick<Storage, 'getItem'> | undefined = storage()): LayoutPolicy {
  try {
    const raw = store?.getItem(key());
    if (!raw || raw.length > 128) return 'automatic';
    const value = JSON.parse(raw) as { policy?: unknown };
    return valid(value.policy) ? value.policy : 'automatic';
  } catch { return 'automatic'; }
}

export function saveLayoutPolicy(policy: LayoutPolicy, store: Pick<Storage, 'setItem'> | undefined = storage()): void {
  if (!valid(policy)) return;
  try { store?.setItem(key(), JSON.stringify({ policy })); } catch { /* optional browser preference */ }
}

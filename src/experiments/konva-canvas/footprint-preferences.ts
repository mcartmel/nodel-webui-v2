import { MAX_PORT_ROWS, type FootprintMode, type FootprintPreference, type PortRows } from './card-footprint';

// Readable layout is the normal experiment behavior; retain an explicit legacy
// escape hatch for comparing against the previous footprint/routing behavior.
export const isReadableEnabled = (value?: string): boolean => value !== '0';
export const readablePortsEnabled = isReadableEnabled((import.meta as ImportMeta & { env: { VITE_KONVA_READABLE?: string } }).env.VITE_KONVA_READABLE);

const VERSION = 1;
const LIMIT = 512;
const key = () => `nodel.konva.footprints.v${VERSION}:${encodeURIComponent(typeof location === 'undefined' ? '/' : location.pathname)}`;
type Override = 'compact' | 'expand' | PortRows; // Rows preserve the original explicit Compact window across reload.
type Stored = { version: 1; entries: Record<string, Override> };
const validRows = (value: unknown): value is PortRows => !!value && typeof value === 'object' &&
  ['left', 'right'].every(side => {
    const rows = (value as Record<string, number>)[side];
    return rows !== undefined && Number.isInteger(rows) && rows >= 0 && rows <= MAX_PORT_ROWS;
  });

// Avoid putting logical names or labels in storage keys while retaining a stable,
// Java-string-code-unit identity (the same semantics as localCardId).
export function footprintPreferenceId(logicalIdentity: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < logicalIdentity.length; i += 1) {
    const code = logicalIdentity.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ (code + i), 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

export class FootprintPreferences {
  private readonly entries = new Map<string, Override>();
  constructor(private readonly storage: Storage | undefined = safeStorage()) {
    try {
      const raw = storage?.getItem(key());
      if (!raw || raw.length > 64 * 1024) return;
      const parsed = JSON.parse(raw) as Partial<Stored> | null;
      if (parsed?.version !== VERSION || !parsed.entries || typeof parsed.entries !== 'object') return;
      for (const [id, mode] of Object.entries(parsed.entries).slice(-LIMIT)) {
        if (!/^[0-9a-f]{16}$/.test(id)) continue;
        if (mode === 'compact' || mode === 'expand') this.entries.set(id, mode);
        else if (validRows(mode)) this.entries.set(id, { left: mode.left, right: mode.right });
      }
    } catch { /* memory-only fallback */ }
  }
  preference(identity: string): FootprintPreference {
    const value = this.entries.get(footprintPreferenceId(identity));
    return typeof value === 'object' ? { mode: 'compact', compactRows: value } : { mode: value ?? 'auto' };
  }
  get(identity: string): FootprintMode { return this.preference(identity).mode; }
  set(identity: string, mode: FootprintMode, baseline?: PortRows): void {
    const id = footprintPreferenceId(identity);
    if (mode === 'auto') this.entries.delete(id);
    else { this.entries.delete(id); this.entries.set(id, mode === 'compact' && baseline ? baseline : mode); }
    while (this.entries.size > LIMIT) this.entries.delete(this.entries.keys().next().value!);
    this.persist();
  }
  private persist(): void {
    try { this.storage?.setItem(key(), JSON.stringify({ version: VERSION, entries: Object.fromEntries(this.entries) } satisfies Stored)); }
    catch { /* retain this-device intent for the current page */ }
  }
  remove(identity: string): void { this.set(identity, 'auto'); }
  clear(): void { this.entries.clear(); this.persist(); }
}

let preferences: FootprintPreferences | undefined;
export const getFootprintPreferences = () => preferences ??= new FootprintPreferences();
export const projectedFootprintPreference = (identity: string): FootprintPreference | undefined =>
  readablePortsEnabled ? getFootprintPreferences().preference(identity) : undefined;

function safeStorage(): Storage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
}

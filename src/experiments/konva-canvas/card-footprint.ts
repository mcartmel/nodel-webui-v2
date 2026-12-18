import { CARD_HEADER_HEIGHT, OVERFLOW_RAIL_HEIGHT, OVERFLOW_SOCKET_OFFSETS, PORTS_TOP, PORT_ROW_HEIGHT, cardHeightForPortCounts, cardHeight, type FixtureNode, type FixturePort, type PortSide } from './fixture';
import type { LocalGraphNode } from './local-graph';
import { SESSION_LAYOUT_WORLD_LIMIT } from './session-layout';

export const MAX_PORT_ROWS = 16;
/** Automatic windows stay compact; explicit physical cards are bounded by the
 * smaller of the validated world extent and Konva's 32,767px canvas edge. */
export const MAX_PHYSICAL_CARD_HEIGHT = Math.min(SESSION_LAYOUT_WORLD_LIMIT * 2, 32_767);
export const MAX_PHYSICAL_PORT_ROWS = Math.floor((MAX_PHYSICAL_CARD_HEIGHT - cardHeightForPortCounts(0, 0)) / PORT_ROW_HEIGHT);
const MIN_ROW_BUDGET = 6;
const SPARE_ROWS = 2;
// Every footprint reserves the same rail band above and below its rows,
// including cards that are not currently windowed. Newly needed rows extend
// the bottom rail without changing the existing row centres.
export const TOP_RAIL_HEIGHT = OVERFLOW_RAIL_HEIGHT;
export const FOOTPRINT_GUTTER = 28;
export const PORT_SIDES = ['left', 'right'] as const;
export const OVERFLOW_DIRECTIONS = ['above', 'below'] as const;
export type OverflowDirection = typeof OVERFLOW_DIRECTIONS[number];
export type PortRows = Readonly<Record<PortSide, number>>;
export type FootprintMode = 'auto' | 'compact' | 'expand' | 'custom';
export interface FootprintPreference { mode: FootprintMode; compactRows?: PortRows; rows?: number }
export interface CustomFootprintRequest { readonly mode: 'custom'; readonly rows: number }

export function validateCustomRows(rows: unknown): asserts rows is number {
  if (!Number.isSafeInteger(rows) || (rows as number) < 0 || (rows as number) > MAX_PHYSICAL_PORT_ROWS) {
    throw new RangeError(`Custom rows must be an integer from 0 to ${MAX_PHYSICAL_PORT_ROWS}`);
  }
}
export type TakeoffRole = 'alias' | 'local';
export type PortAttachment = { side: PortSide; row: number; compact?: true } | { side: PortSide; direction: OverflowDirection; role: TakeoffRole };

export const isFullyInspected = (node: LocalGraphNode): boolean =>
  node.origin === 'local' ? node.bindingsRead === 'read' : node.inspectionState === 'read';

export function visibleRowBudget(viewportHeight: number): number {
  const fit = Math.floor((0.6 * viewportHeight - cardHeightForPortCounts(0, 0)) / PORT_ROW_HEIGHT);
  return Math.min(MAX_PORT_ROWS, Math.max(MIN_ROW_BUDGET, Number.isFinite(fit) ? fit + 1 : MIN_ROW_BUDGET));
}

export function initialFootprintRows(known: PortRows, fullyInspected: boolean, viewportHeight: number): PortRows {
  const limit = visibleRowBudget(viewportHeight);
  const spare = fullyInspected ? 0 : SPARE_ROWS;
  return { left: Math.min(limit, known.left + spare), right: Math.min(limit, known.right + spare) };
}

const emptyRows: PortRows = { left: 0, right: 0 };
const tallest = ({ left, right }: PortRows) => Math.max(left, right);

/** A fixed top-left, an independent window per rail, and a single physical cap. */
export function decideFootprintRows(known: PortRows, viewportHeight: number, mode: FootprintMode,
  current: PortRows = emptyRows, compact: PortRows = emptyRows, safeHeight = Infinity, customRows?: number, retainCapacity = true): PortRows {
  if (mode === 'custom') validateCustomRows(customRows);
  const rowsAllowed = Math.floor((safeHeight - footprintHeight(emptyRows)) / PORT_ROW_HEIGHT);
  const capacity = Math.min(MAX_PHYSICAL_PORT_ROWS, Math.max(retainCapacity ? tallest(current) : 0, rowsAllowed));
  const budget = mode === 'expand' ? tallest(known) : mode === 'custom' ? customRows! : Math.max(tallest(current), visibleRowBudget(viewportHeight));
  const size = (side: PortSide) => Math.min(capacity, mode === 'compact' ? compact[side]
    : mode === 'custom' ? budget : Math.max(current[side], Math.min(budget, known[side])));
  return { left: size('left'), right: size('right') };
}

export const footprintHeight = (rows: PortRows): number => cardHeightForPortCounts(rows.left, rows.right);
export const takeoffRole = (port: FixturePort): TakeoffRole => port.localKind?.startsWith('local-') ? 'local' : 'alias';

interface RankedPort { port: FixturePort; rank: number }
const newSide = () => ({ ordered: [] as RankedPort[], localPrefix: [0], start: 0 });

/** Append-only ranks and independent side-local windows. No graph ID depends on a row. */
export class CardFootprint {
  private readonly known = new Map<string, RankedPort>();
  private readonly sides = { left: newSide(), right: newSide() };

  constructor(readonly rows: PortRows, private readonly compactRows: PortRows = rows) {}

  get height(): number { return footprintHeight(this.rows); }
  get capacity(): number { return tallest(this.rows); }
  get compactBaseline(): PortRows { return this.compactRows; }
  get counts(): PortRows { return { left: this.sides.left.ordered.length, right: this.sides.right.ordered.length }; }

  /** Make space for known late ports while retaining independent page starts. */
  autoSize(known: PortRows, viewportHeight: number, keepVisible: Iterable<string> = []): CardFootprint | undefined {
    const rows = { ...decideFootprintRows(known, viewportHeight, 'auto', this.rows) };
    for (const side of PORT_SIDES) if (this.rows[side] === 0 && known[side] <= 1) rows[side] = 0;
    if (rows.left === this.rows.left && rows.right === this.rows.right) return;
    return this.withRows(rows, keepVisible);
  }

  sized(mode: FootprintMode, viewportHeight: number, safeHeight = Infinity,
    keepVisible: Iterable<string> = [], mounted = true, compact = this.compactRows, customRows?: number, retainRows = mode === 'expand', retainCapacity = true): CardFootprint | undefined {
    const known = this.counts;
    // Explicit Auto is a reset and may reduce a prior Custom/expanded card.
    // Automatic discovery sizing uses autoSize(), which keeps the current floor.
    const current = mounted && retainRows ? this.rows : emptyRows;
    const rows = { ...decideFootprintRows(known, viewportHeight, mode, current, compact, safeHeight, customRows, retainCapacity) };
    // A zero-row side with a sole port stays physically compact; its logical
    // socket is rendered in the shared rail band. A second arrival promotes it
    // to ordinary rows when the safe-height budget permits.
    if (mode === 'auto') for (const side of PORT_SIDES) {
      if (this.rows[side] === 0 && known[side] <= 1) rows[side] = 0;
    }
    if (rows.left === this.rows.left && rows.right === this.rows.right) return;
    return this.withRows(rows, keepVisible);
  }

  append(ports: Iterable<FixturePort>): void {
    for (const port of ports) {
      const prior = this.known.get(port.id);
      if (prior) {
        // IDs encode endpoint role/direction; enrichment can refresh its label.
        prior.port = port;
        continue;
      }
      const { ordered, localPrefix } = this.sides[port.side];
      const entry = { port, rank: ordered.length };
      this.known.set(port.id, entry);
      ordered.push(entry);
      localPrefix.push(localPrefix[entry.rank]! + Number(takeoffRole(port) === 'local'));
    }
  }

  attachment(portId: string): PortAttachment | undefined {
    const entry = this.known.get(portId);
    if (!entry) return;
    const { port, rank } = entry;
    const { side } = port;
    const row = rank - this.start(side);
    return row >= 0 && row < this.rows[side]
      ? { side, row }
      : this.compactRow(side) && row === 0 ? { side, row: 0, compact: true }
      : { side, direction: row < 0 ? 'above' : 'below', role: takeoffRole(port) };
  }

  /** A single port may occupy the shared 48-unit rail band without allocating a row. */
  compactRow(side: PortSide): boolean { return this.rows[side] === 0 && this.sides[side].ordered.length === 1; }

  compactRowCenter(): number { return CARD_HEADER_HEIGHT + OVERFLOW_RAIL_HEIGHT; }

  overflowSocketOffset(side: PortSide, direction: OverflowDirection, role: TakeoffRole): number {
    const roles = (['alias', 'local'] as const).filter(candidate => this.overflowCount(side, direction, candidate) > 0);
    return roles.length === 1 && roles[0] === role ? OVERFLOW_RAIL_HEIGHT / 2 : OVERFLOW_SOCKET_OFFSETS[direction][role];
  }

  /** Window-local indices, independent of the renderer's viewport. */
  *visible(side: PortSide, first = 0, pastLast = Infinity): IterableIterator<FixturePort> {
    const { ordered, start } = this.sides[side];
    if (this.compactRow(side)) { if (first <= 0 && pastLast > 0) yield ordered[0]!.port; return; }
    const end = Math.min(start + this.rows[side], start + pastLast, ordered.length);
    for (let rank = start + Math.max(0, first); rank < end; rank++) yield ordered[rank]!.port;
  }

  visiblePort(id: string): FixturePort | undefined {
    const attachment = this.attachment(id);
    return attachment && 'row' in attachment ? this.known.get(id)?.port : undefined;
  }

  start(side: PortSide): number { return this.sides[side].start; }
  maxStart(side: PortSide): number { return Math.max(0, this.sides[side].ordered.length - this.rows[side]); }
  canScroll(side: PortSide): boolean { return this.rows[side] > 0 && this.maxStart(side) > 0; }

  overflowCount(side: PortSide, direction?: OverflowDirection, role?: TakeoffRole): number {
    const { ordered, localPrefix, start } = this.sides[side];
    const compact = this.compactRow(side);
    const end = Math.min(start + this.rows[side], ordered.length);
    const above = direction === 'below' ? 0 : start;
    const below = direction === 'above' ? 0 : ordered.length - end;
    if (compact) return 0;
    if (!role) return above + below;
    const local = (direction === 'below' ? 0 : localPrefix[start]!) +
      (direction === 'above' ? 0 : localPrefix[ordered.length]! - localPrefix[end]!);
    return role === 'local' ? local : above + below - local;
  }

  railTop(direction: OverflowDirection): number {
    return direction === 'above' ? CARD_HEADER_HEIGHT : PORTS_TOP + Math.max(this.rows.left, this.rows.right) * PORT_ROW_HEIGHT;
  }

  /** Only ranks in the symmetric sweep of the windows change physical seats.
   * A tall jump includes the ranks that cross directly between rails. */
  move(side: PortSide, next: number): readonly string[] {
    if (!this.canScroll(side) || !Number.isFinite(next)) return [];
    const state = this.sides[side];
    next = Math.max(0, Math.min(this.maxStart(side), Math.trunc(next)));
    if (next === state.start) return [];
    const firstChanged = Math.min(state.start, next);
    const pastLastChanged = Math.max(state.start, next) + this.rows[side];
    state.start = next;
    const changed: string[] = [];
    for (let rank = firstChanged; rank < pastLastChanged; rank++) changed.push(state.ordered[rank]!.port.id);
    return changed;
  }

  reveal(portId: string): readonly string[] {
    const entry = this.known.get(portId);
    if (!entry) return [];
    const { port: { side }, rank } = entry;
    const start = this.start(side);
    if (rank < start) return this.move(side, rank);
    if (rank >= start + this.rows[side]) return this.move(side, rank - this.rows[side] + 1);
    return [];
  }

  get canExpand(): boolean { return PORT_SIDES.some(side => this.rows[side] < MAX_PHYSICAL_PORT_ROWS && this.overflowCount(side) > 0); }
  get canCompact(): boolean { return PORT_SIDES.some(side => this.rows[side] > this.compactRows[side]); }

  /** Preserve surviving ranks and the window as much as possible on an owner diff. */
  reconcile(ports: readonly FixturePort[], keepVisible: Iterable<string>): CardFootprint {
    const remaining = new Map(ports.map(port => [port.id, port]));
    const next = new CardFootprint(this.rows, this.compactRows);
    for (const { port } of this.known.values()) {
      const current = remaining.get(port.id);
      if (current) { next.append([current]); remaining.delete(port.id); }
    }
    next.append(remaining.values());
    for (const side of PORT_SIDES) next.sides[side].start = Math.min(this.start(side), next.maxStart(side));
    for (const id of keepVisible) next.reveal(id);
    return next;
  }

  resize(mode: 'expand' | 'compact', keepVisible: Iterable<string> = []): CardFootprint | undefined {
    if (mode === 'expand' ? !this.canExpand : !this.canCompact) return;
    const expandedRows = (side: PortSide) => Math.min(MAX_PHYSICAL_PORT_ROWS, this.counts[side]);
    const next = this.withRows(mode === 'compact' ? this.compactRows : { left: expandedRows('left'), right: expandedRows('right') }, keepVisible);
    return next;
  }

  private withRows(rows: PortRows, keepVisible: Iterable<string>): CardFootprint {
    const next = new CardFootprint(rows, this.compactRows);
    next.append(Array.from(this.known.values(), ({ port }) => port));
    for (const side of PORT_SIDES) {
      if (next.canScroll(side)) next.sides[side].start = Math.min(this.start(side), next.maxStart(side));
    }
    for (const id of keepVisible) next.reveal(id);
    return next;
  }

  /** Restore geometry without restoring the old inventory. Prefer surviving visible identities. */
  restoreWindow(rows: PortRows, starts: PortRows, visible: Readonly<Record<PortSide, readonly string[]>>): CardFootprint {
    const next = this.withRows(rows, []);
    for (const side of PORT_SIDES) {
      let start = starts[side];
      for (const [offset, id] of visible[side].entries()) {
        const entry = next.known.get(id);
        if (entry?.port.side === side) { start = entry.rank - offset; break; }
      }
      next.move(side, start);
    }
    return next;
  }
}

export function createCardFootprint(ports: readonly FixturePort[], fullyInspected: boolean, viewportHeight: number,
  preference?: FootprintPreference): CardFootprint {
  const known = { left: 0, right: 0 };
  for (const { side } of ports) known[side] += 1;
  if (preference?.mode === 'custom') validateCustomRows(preference.rows);
  const initial = preference ? decideFootprintRows(known, viewportHeight, 'auto') : initialFootprintRows(known, fullyInspected, viewportHeight);
  // Small cards keep their birth footprint; dense cards get a genuinely smaller option.
  const compactLimit = Math.min(6, tallest(initial) >= 6 ? tallest(initial) - 2 : tallest(initial));
  const compact = preference?.compactRows ?? { left: Math.min(compactLimit, initial.left), right: Math.min(compactLimit, initial.right) };
  const footprint = preference ? new CardFootprint(decideFootprintRows(known, viewportHeight, preference.mode, emptyRows, compact, Infinity, preference.rows), compact)
    : new CardFootprint(initial);
  footprint.append(ports);
  return footprint;
}

/** Includes the reserved rail; callers supply live positions and reserved drag origins. */
export function canExpandFootprint(card: FixtureNode, proposed: CardFootprint, occupied: Iterable<FixtureNode>, gutter = FOOTPRINT_GUTTER): boolean {
  for (const other of occupied) {
    if (other.id === card.id) continue;
    if (card.x + card.width + gutter <= other.x || other.x + other.width + gutter <= card.x ||
      card.y + proposed.height + gutter <= other.y || other.y + cardHeight(other) + gutter <= card.y) continue;
    return false;
  }
  return true;
}

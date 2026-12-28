import { localNodeKey, type LocalPortKind } from './local-graph';
import { isUndeclaredAlias, type DeclaredAliasKeys } from './declared-bindings';
import {
  assignmentKey, decodeRememberedAssignment, decodeRememberedCard, incompleteHistory, isRememberedKey,
  type RememberedAssignment, type RememberedCard, type RememberedHistoryWarning
} from './remembered-map-model';
import type { RememberedOwnerEvidence } from './remembered-map-evidence';
import type { RememberedDelta } from './remembered-map-store';
import type { PreviewObservations } from './preview-coordinator';

export interface RememberedPort {
  readonly id: string;
  readonly cardKey: string;
  readonly kind: LocalPortKind;
  readonly name: string;
}
export interface RememberedWire {
  readonly id: string;
  readonly row: RememberedAssignment;
  readonly evidence: 'live' | 'historical';
  readonly from: RememberedPort;
  readonly to: RememberedPort;
}
export interface RememberedDisplayCard {
  readonly card: RememberedCard;
  readonly evidence: 'live' | 'historical';
}
export type RememberedWireChange =
  { readonly op: 'add'; readonly wire: RememberedWire } |
  { readonly op: 'promote' | 'demote' | 'replace'; readonly before: RememberedWire; readonly wire: RememberedWire } |
  { readonly op: 'remove'; readonly before: RememberedWire };
export interface RememberedOverlayChange {
  readonly cards: ReadonlyMap<string, RememberedDisplayCard | null>;
  readonly wires: readonly RememberedWireChange[];
  readonly portsAdded: readonly RememberedPort[];
  readonly portsRemoved: readonly RememberedPort[];
  readonly persist: Pick<RememberedDelta, 'cards' | 'assignments'>;
  readonly warnings: readonly RememberedHistoryWarning[];
}

function wire(row: RememberedAssignment, evidence: RememberedWire['evidence']): RememberedWire {
  const port = (cardKey: string, kind: LocalPortKind, name: string): RememberedPort =>
    ({ id: JSON.stringify(['port', cardKey, kind, localNodeKey(name)]), cardKey, kind, name });
  const owner = port(row.ownerKey, `remote-${row.kind}`, row.alias);
  const target = port(row.targetKey, `local-${row.kind}`, row.endpoint);
  return { id: assignmentKey(row), row, evidence, from: row.kind === 'action' ? owner : target, to: row.kind === 'action' ? target : owner };
}

function sameAssignment(a: RememberedAssignment, b: RememberedAssignment): boolean {
  return a.targetKey === b.targetKey && localNodeKey(a.endpoint) === localNodeKey(b.endpoint);
}

interface Patch {
  displayCards: Map<string, RememberedDisplayCard | null>;
  wireChanges: RememberedWireChange[];
  portsBefore: Map<string, RememberedPort | undefined>;
  storedCards: Map<string, RememberedCard | null>;
  storedAssignments: Map<string, RememberedAssignment | null>;
  warnings: RememberedHistoryWarning[];
}

/** Display-only state. Never pass its cards/edges into the live graph or inspection admission.
 * Owner changes and port refcounts are reconciled together. The renderer consumes the returned
 * patch once (edge/selection/lanes first, rebuild changed card rows, settle incident shapes). */
export class RememberedOverlay {
  private readonly cards = new Map<string, RememberedDisplayCard>();
  private readonly shown = new Set<string>();
  private readonly awaitingEvidence = new Set<string>();
  private readonly forgotten = new Set<string>();
  private readonly completeOwners = new Set<string>();
  private readonly stillEligibleForHistory = new Map<string, DeclaredAliasKeys>();
  private readonly byOwner = new Map<string, Map<string, RememberedWire>>();
  private readonly incident = new Map<string, Map<string, RememberedWire>>();
  private readonly visible = new Map<string, RememberedWire>();
  private readonly ports = new Map<string, { port: RememberedPort; count: number }>();
  private liveCount = 0;

  /** Build from validated history. Late history must go through addHistory; live evidence wins. */
  constructor(history?: PreviewObservations) { if (history) this.addHistory(history); }

  get displayedCards(): IterableIterator<RememberedDisplayCard> {
    return this.displayed();
  }

  get counts() { return { live: this.liveCount, historical: this.visible.size - this.liveCount }; }

  get displayedWires(): IterableIterator<RememberedWire> { return this.visible.values(); }
  displayedCard(key: string): RememberedDisplayCard | undefined { return this.shown.has(key) ? this.cards.get(key) : undefined; }
  displayedWire(id: string): RememberedWire | undefined { return this.visible.get(id); }
  wiresFor(key: string): IterableIterator<RememberedWire> { return (this.incident.get(key) ?? new Map()).values(); }

  *portsFor(cardKey: string): IterableIterator<RememberedPort> {
    const seen = new Set<string>();
    for (const id of this.incident.get(cardKey)?.keys() ?? []) {
      const row = this.visible.get(id);
      if (!row) continue;
      for (const port of [row.from, row.to]) if (port.cardKey === cardKey && !seen.has(port.id)) {
        seen.add(port.id);
        yield this.ports.get(port.id)!.port;
      }
    }
  }

  addHistory(history: PreviewObservations): RememberedOverlayChange {
    return this.change((patch) => {
      for (const input of history.cards) {
        const card = decodeRememberedCard(input);
        if (!card || this.forgotten.has(card.key)) continue;
        const current = this.cards.get(card.key);
        if (!current) this.cards.set(card.key, { card, evidence: 'historical' });
        else if (current.evidence === 'live' && card.lastSeenAt > current.card.lastSeenAt) {
          const merged = { ...current, card: { ...current.card, lastSeenAt: card.lastSeenAt } };
          this.cards.set(card.key, merged);
          if (this.shown.has(card.key)) {
            patch.displayCards.set(card.key, merged);
            patch.storedCards.set(card.key, merged.card);
          }
        }
        // Already on disk: mounting history does not write timestamps or certify presence.
        this.show(card.key, patch, false);
      }
      for (const input of history.assignments) {
        const row = decodeRememberedAssignment(input);
        if (!row || !this.cards.has(row.ownerKey) || !this.cards.has(row.targetKey)) continue;
        const id = assignmentKey(row);
        if (this.forgotten.has(row.ownerKey) || this.forgotten.has(row.targetKey)) {
          // A late cache read may have preceded this generation's successful forget.
          continue;
        }
        if (this.byOwner.get(row.ownerKey)?.has(id) || this.completeOwners.has(row.ownerKey) ||
          isUndeclaredAlias(this.stillEligibleForHistory.get(row.ownerKey), row.kind, row.alias)) {
          const current = this.byOwner.get(row.ownerKey)?.get(id);
          if (current?.evidence === 'live') {
            patch.storedAssignments.set(id, decodeRememberedAssignment(this.visible.get(id)?.row) ?? null);
          } else if (!current) patch.storedAssignments.set(id, null);
          continue;
        }
        this.setWire(wire(row, 'historical'), undefined, patch, false);
      }
    });
  }

  /** Only call with current inventory/advertisement/reference evidence, not cached card names. */
  observeCards(cards: Iterable<RememberedCard>, allowLiveOnly = false): RememberedOverlayChange {
    return this.change((patch) => {
      let omitted = 0;
      for (const input of cards) {
        const cacheable = decodeRememberedCard(input);
        if (!cacheable) ++omitted;
        const card = cacheable ?? (allowLiveOnly ? input : undefined);
        if (!card) continue;
        const before = this.cards.get(card.key);
        if (before?.evidence === 'live' && (before.card.lastSeenAt > card.lastSeenAt ||
            (before.card.lastSeenAt === card.lastSeenAt && before.card.name === card.name))) continue;
        // A provisional card is just a mount held for queued publication. Its
        // forgotten timestamp (even one ahead of this clock) is not a baseline.
        const provisional = before?.evidence === 'historical' && this.forgotten.has(card.key);
        const fresh = before && !provisional && card.lastSeenAt < before.card.lastSeenAt ? { ...card, lastSeenAt: before.card.lastSeenAt } : card;
        const display = { card: fresh, evidence: 'live' } as const;
        this.cards.set(card.key, display);
        if (this.shown.has(card.key)) {
          patch.displayCards.set(card.key, display);
          if (cacheable) patch.storedCards.set(card.key, fresh);
        } else if (this.awaitingEvidence.has(card.key)) this.show(card.key, patch, true);
      }
      if (omitted) patch.warnings.push(incompleteHistory('card-not-cacheable', omitted));
    });
  }

  /** Include every mounted card (even offscreen), not every advertisement. */
  markDisplayed(keys: Iterable<string>): RememberedOverlayChange {
    return this.change((patch) => {
      for (const key of keys) {
        if (this.cards.has(key)) this.show(key, patch, true);
        else if (isRememberedKey(key)) this.awaitingEvidence.add(key);
      }
    });
  }

  reconcileOwner(evidence: RememberedOwnerEvidence): RememberedOverlayChange {
    return this.change((patch) => {
      patch.warnings.push(...(evidence.warnings ?? []));
      const { ownerKey, declaredAliases } = evidence;
      const old = this.byOwner.get(ownerKey);
      const positive = new Map<string, RememberedAssignment>();
      const conflicts = new Set<string>();
      let complete = evidence.coverage === 'complete';
      let omitted = 0;
      for (const [incoming, renderOnly] of [...evidence.assignments.map(row => [row, false] as const), ...(evidence.liveOnly ?? []).map(row => [row, true] as const)]) {
        const row = renderOnly ? incoming : decodeRememberedAssignment(incoming);
        if (!row || row.ownerKey !== ownerKey) { complete = false; ++omitted; continue; }
        const id = assignmentKey(row);
        const existing = positive.get(id);
        if (existing && !sameAssignment(existing, row)) { complete = false; conflicts.add(id); }
        else if (!existing || JSON.stringify(row) < JSON.stringify(existing)) positive.set(id, row);
      }
      if (omitted) patch.warnings.push(incompleteHistory('assignment-not-cacheable', omitted));
      for (const id of conflicts) positive.delete(id);
      if (complete) {
        this.completeOwners.add(ownerKey);
        this.stillEligibleForHistory.delete(ownerKey);
      } else if (declaredAliases && !this.completeOwners.has(ownerKey)) {
        // A later declaration can make a new assignment possible, but cannot
        // revive an old cached assignment that an earlier schema ruled out.
        const prior = this.stillEligibleForHistory.get(ownerKey);
        const intersection = (old: ReadonlySet<string>, current: ReadonlySet<string>) => new Set([...old].filter(key => current.has(key)));
        this.stillEligibleForHistory.set(ownerKey, prior ? {
          actions: intersection(prior.actions, declaredAliases.actions), events: intersection(prior.events, declaredAliases.events)
        } : declaredAliases);
      }
      for (const before of [...(old?.values() ?? [])]) {
        if (positive.has(before.id)) continue;
        if (complete || isUndeclaredAlias(declaredAliases, before.row.kind, before.row.alias)) this.setWire(undefined, before, patch, true);
        else if (before.evidence === 'live') this.setWire({ ...before, evidence: 'historical' }, before, patch, false);
      }
      for (const row of positive.values()) {
        const next = wire(row, 'live');
        this.setWire(next, old?.get(next.id), patch, true);
      }
    });
  }

  /** Apply only after durable forget commits. A later genuine observation may be displayed again. */
  forgetCommitted(key: string): RememberedOverlayChange {
    return this.forgetManyCommitted(new Set([key]));
  }

  forgetManyCommitted(keys: ReadonlySet<string>, retainedLive?: ReadonlySet<string>, protectedKeys?: ReadonlySet<string>): RememberedOverlayChange {
    return this.change((patch) => {
      for (const key of keys) {
        this.forgotten.add(key);
        // A card observed again after the write committed can already be
        // live, but its older saved wires and late cache rows still must go.
        if (retainedLive?.has(key)) {
          const display = this.displayedCard(key);
          if (display?.evidence === 'live' && decodeRememberedCard(display.card)) patch.storedCards.set(key, display.card);
        } else if (protectedKeys?.has(key)) {
          // A queued observation protects the mounted card, not its saved
          // history. Require the observation itself before staging it again.
          const display = this.cards.get(key);
          if (display?.evidence === 'live') this.cards.set(key, { ...display, evidence: 'historical' });
        } else {
          this.cards.delete(key);
          this.awaitingEvidence.delete(key);
          if (this.shown.delete(key)) patch.displayCards.set(key, null);
        }
      }
      for (const key of keys) for (const row of this.incident.get(key)?.values() ?? []) {
        const { ownerKey, targetKey } = row.row;
        if (row.evidence === 'live' && (!keys.has(ownerKey) || retainedLive?.has(ownerKey)) &&
          (!keys.has(targetKey) || retainedLive?.has(targetKey))) {
          // The committed removal also discarded incident edits staged in its
          // write flight. Re-stage only current, cacheable live rows.
          if (this.visible.has(row.id) && !patch.storedAssignments.has(row.id)) {
            const stored = this.cacheableAssignment(row);
            if (stored) patch.storedAssignments.set(row.id, stored);
          }
          continue;
        }
        // Removing the row clears both incident indexes, including self-loops.
        this.setWire(undefined, row, patch, false);
      }
    });
  }

  clearHistory(): RememberedOverlayChange {
    return this.change((patch) => {
      for (const [key, display] of this.cards) if (display.evidence === 'historical') {
        this.cards.delete(key);
        if (this.shown.delete(key)) patch.displayCards.set(key, null);
      }
      for (const owner of this.byOwner.values()) for (const row of owner.values()) {
        if (row.evidence === 'historical') this.setWire(undefined, row, patch, false);
      }
    });
  }

  private *displayed(): IterableIterator<RememberedDisplayCard> { for (const key of this.shown) yield this.cards.get(key)!; }

  private show(key: string, patch: Patch, persist: boolean): void {
    const display = this.cards.get(key);
    if (!display || this.shown.has(key)) return;
    this.awaitingEvidence.delete(key);
    this.shown.add(key);
    patch.displayCards.set(key, display);
    // A late disk card can be shown for the first time already carrying stronger live evidence.
    if (display.evidence === 'live' && decodeRememberedCard(display.card)) patch.storedCards.set(key, display.card);
    for (const row of this.incident.get(key)?.values() ?? []) this.updateVisible(row.id, row, patch, persist || row.evidence === 'live');
  }

  private change(run: (patch: Patch) => void): RememberedOverlayChange {
    const patch: Patch = { displayCards: new Map(), wireChanges: [], portsBefore: new Map(), storedCards: new Map(), storedAssignments: new Map(), warnings: [] };
    run(patch);
    const portsAdded: RememberedPort[] = [];
    const portsRemoved: RememberedPort[] = [];
    for (const [id, before] of patch.portsBefore) {
      const after = this.ports.get(id)?.port;
      if (!before && after) portsAdded.push(after);
      if (before && !after) portsRemoved.push(before);
    }
    const { displayCards: cards, wireChanges: wires, storedCards, storedAssignments } = patch;
    return { cards, wires, portsAdded, portsRemoved, warnings: patch.warnings, persist: {
      ...(storedCards.size ? { cards: storedCards } : {}), ...(storedAssignments.size ? { assignments: storedAssignments } : {})
    } };
  }

  private setWire(next: RememberedWire | undefined, before: RememberedWire | undefined, patch: Patch, persist: boolean): void {
    if (before && next && before.evidence === next.evidence && JSON.stringify(before.row) === JSON.stringify(next.row)) return;
    if (before) {
      this.byOwner.get(before.row.ownerKey)?.delete(before.id);
      for (const key of new Set([before.row.ownerKey, before.row.targetKey])) {
        const incident = this.incident.get(key);
        incident?.delete(before.id);
        if (!incident?.size) this.incident.delete(key);
      }
    }
    if (next) {
      const owner = this.byOwner.get(next.row.ownerKey) ?? new Map<string, RememberedWire>();
      owner.set(next.id, next);
      this.byOwner.set(next.row.ownerKey, owner);
      for (const key of new Set([next.row.ownerKey, next.row.targetKey])) {
        const incident = this.incident.get(key) ?? new Map<string, RememberedWire>();
        incident.set(next.id, next);
        this.incident.set(key, incident);
      }
    }
    if (next || before) this.updateVisible((next ?? before)!.id, next, patch, persist);
  }

  private updateVisible(id: string, row: RememberedWire | undefined, patch: Patch, persist: boolean): void {
    const before = this.visible.get(id);
    const next = row && this.shown.has(row.row.ownerKey) && this.shown.has(row.row.targetKey) ? row : undefined;
    if (before === next) return;
    if (before) {
      this.visible.delete(id);
      this.updatePort(before.from, -1, patch);
      this.updatePort(before.to, -1, patch);
      if (before.evidence === 'live') --this.liveCount;
    }
    if (next) {
      this.visible.set(id, next);
      this.updatePort(next.from, 1, patch);
      this.updatePort(next.to, 1, patch);
      if (next.evidence === 'live') ++this.liveCount;
    }
    if (next && before) {
      const op = !sameAssignment(next.row, before.row) ? 'replace'
        : next.evidence !== before.evidence ? next.evidence === 'live' ? 'promote' : 'demote' : 'replace';
      patch.wireChanges.push({ op, before, wire: next });
    } else if (next) patch.wireChanges.push({ op: 'add', wire: next });
    else if (before) patch.wireChanges.push({ op: 'remove', before });
    if (persist && (!before || !next || JSON.stringify(before.row) !== JSON.stringify(next.row))) {
      const stored = next ? this.cacheableAssignment(next) : null;
      if (stored || before) patch.storedAssignments.set(id, stored);
    }
  }

  private cacheableAssignment(wire: RememberedWire): RememberedAssignment | null {
    return decodeRememberedAssignment(wire.row) && [wire.row.ownerKey, wire.row.targetKey].every(key => {
      const card = this.cards.get(key)?.card;
      return card && decodeRememberedCard(card);
    }) ? wire.row : null;
  }

  private updatePort(port: RememberedPort, delta: 1 | -1, patch: Patch): void {
    const before = this.ports.get(port.id);
    if (!patch.portsBefore.has(port.id)) patch.portsBefore.set(port.id, before?.port);
    const count = (before?.count ?? 0) + delta;
    if (count === 0) this.ports.delete(port.id);
    else this.ports.set(port.id, { port: before?.port ?? patch.portsBefore.get(port.id) ?? port, count });
  }
}

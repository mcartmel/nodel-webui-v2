import { enrichmentClock, type EnrichmentClock } from './enrichment-limiter';

export type RefreshStatusKind = 'action' | 'event';
export type RefreshKind = 'bindings' | RefreshStatusKind | 'local' | 'http';
export type RefreshReason = 'manual' | 'save';
export type RefreshPriority = RefreshReason | 'background' | 'inspector';
export type RefreshOutcome = boolean | 'deferred' | 'continue' | 'incomplete';

export interface RefreshJob {
  /** Canonical owner key. Inventory jobs use the empty string and are identified by kind. */
  key: string;
  kind: RefreshKind;
  priority: RefreshPriority;
}

export interface RefreshQueueOptions {
  readonly retryAt?: (key: string) => number;
  /** Monotonic milliseconds and deferred, cancellable timers. */
  clock?: EnrichmentClock;
  /** True on success, false or rejection on failure, or 'deferred' if admission was skipped. Guard publication with signal. */
  run: (job: RefreshJob, signal: AbortSignal) => Promise<RefreshOutcome>;
}

export const REFRESH_REQUEST_SPACING_MS = 2_000;
const ownerInterval = 60_000;
const maxBackoff = 900_000;
const failureIntervals = [30_000, 60_000, 120_000, 300_000, 600_000, maxBackoff];
const statusKinds = ['action', 'event'] as const;
const maxPriorityStreak = 4;
const saveRetries = 2;
const deferredDelay = 5_000;

interface Slot {
  key: string;
  kind: RefreshKind;
  interval: number;
  due: number;
  failures: number;
  continuing?: boolean;
  cooldownDue?: number;
  lastCompleted?: number;
}

interface Intent {
  reason: RefreshReason;
  due: number;
  retries: number;
  /** Undefined until configuration succeeds; then a snapshot of the configured kinds. */
  status?: RefreshStatusKind[];
}

interface Owner {
  bindings: Slot;
  status: Partial<Record<RefreshStatusKind, Slot>>;
  intent?: Intent;
  manualAfter: number;
}

interface Work {
  slot: Slot;
  priority: RefreshPriority;
  intent?: Intent;
}

interface Running {
  work: Work;
  controller: AbortController;
}

function makeSlot(key: string, kind: RefreshKind, interval: number, due: number): Slot {
  return { key, kind, interval, due, failures: 0 };
}

function jitter(slot: Slot, attempt: number, delay: number) {
  // Stable per owner/kind/attempt, so failures do not fall into lockstep and
  // the scheduler has no dependency on wall time or a global random source.
  const seed = `${slot.kind}:${slot.key}:${attempt}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193);
  return delay + Math.floor(delay * (hash >>> 0) / 0x100000000 / 5);
}

function retryDelay(slot: Slot) {
  // An inventory failure must not make that inventory poll faster.
  const floor = slot.kind === 'local' || slot.kind === 'http' ? slot.interval : 0;
  return Math.min(maxBackoff, jitter(slot, slot.failures,
    Math.max(floor, failureIntervals[slot.failures - 1] ?? maxBackoff)));
}

/** Logical refresh scheduler, separate from the page's physical transport limiter. */
export class RefreshQueue {
  readonly #retryAt: RefreshQueueOptions['retryAt'];
  readonly #clock: EnrichmentClock;
  readonly #run: RefreshQueueOptions['run'];
  readonly #owners = new Map<string, Owner>();
  readonly #inventory = [makeSlot('', 'local', 60_000, Infinity), makeSlot('', 'http', 120_000, Infinity)];
  #timer: { handle: number; due: number } | undefined;
  #rolling: Running | undefined;
  #targeted: Running | undefined;
  #subjectKey: string | undefined;
  #bindingOwnerKey: string | undefined;
  #nextStart = -Infinity;
  #priorityStreak = 0;
  #suspended = true;
  #background = true;
  #disposed = false;

  constructor({ clock = enrichmentClock, run, retryAt }: RefreshQueueOptions) {
    this.#retryAt = retryAt;
    this.#clock = clock;
    this.#run = run;
  }

  /** Replace eligibility with the parent's validated, current owner snapshot. */
  setOwners(owners: ReadonlyMap<string, ReadonlySet<RefreshStatusKind>>): void {
    if (this.#disposed) return;
    let changed = false;
    for (const key of this.#owners.keys()) {
      if (!owners.has(key)) { this.#owners.delete(key); changed = true; }
    }
    const now = this.#clock.now();
    for (const [key, kinds] of owners) {
      let owner = this.#owners.get(key);
      if (!owner) {
        owner = { bindings: makeSlot(key, 'bindings', ownerInterval, now), status: {}, manualAfter: -Infinity };
        this.#owners.set(key, owner);
        changed = true;
      }
      for (const kind of statusKinds) {
        if (kinds.has(kind)) {
          if (!owner.status[kind]) { owner.status[kind] = makeSlot(key, kind, ownerInterval, now); changed = true; }
        } else if (owner.status[kind]) {
          delete owner.status[kind];
          if (owner.intent?.status) {
            owner.intent.status = owner.intent.status.filter((pending) => pending !== kind);
            if (!owner.intent.status.length) delete owner.intent;
          }
          changed = true;
        }
      }
    }
    if (!changed) return;
    for (const active of [this.#rolling, this.#targeted]) {
      if (active && !this.#isCurrent(active.work.slot)) active.controller.abort();
    }
    this.#wake();
  }

  /** Credit binding reads completed by a full scan; do not consume targeted work or status freshness. */
  seedChecks(keys: Iterable<string>): void {
    if (this.#disposed) return;
    const now = this.#clock.now();
    for (const key of keys) {
      const slot = this.#owners.get(key)?.bindings;
      if (!slot) continue;
      slot.due = now + slot.interval;
      slot.lastCompleted = now;
      slot.failures = 0;
      delete slot.continuing;
      delete slot.cooldownDue;
    }
  }

  /** A changed authority or failed status needs a configuration read, not a status-only switch. */
  recheck(keys: Iterable<string>) {
    const now = this.#clock.now();
    for (const key of keys) {
      const slot = this.#owners.get(key)?.bindings;
      if (slot) slot.due = Math.min(slot.due, now);
    }
    this.#wake();
  }

  /** Focus changes only reprioritize due work; they do not invalidate freshness/backoff. */
  inspect(subjectKey?: string, bindingOwnerKey?: string): void {
    if (this.#disposed || (subjectKey === this.#subjectKey && bindingOwnerKey === this.#bindingOwnerKey)) return;
    this.#subjectKey = subjectKey;
    this.#bindingOwnerKey = bindingOwnerKey;
    this.#wake();
  }

  request(key: string, reason: RefreshReason): void {
    const owner = this.#owners.get(key);
    if (this.#disposed || !owner) return;
    const now = this.#clock.now();
    if (reason === 'manual') {
      // Pending/active work already represents this click. Explicitly retrying
      // can advance a sleeping post-save retry without creating another job.
      if (owner.intent) owner.intent.due = Math.min(owner.intent.due, now);
      else if (owner.manualAfter <= now) owner.intent = { reason, due: now, retries: 0 };
      else return;
    } else {
      const active = this.#targeted;
      const runningForOwner = active && !active.controller.signal.aborted && this.#isOwnerWork(active, key);
      // An intent object represents one dirty batch. Replace it when a fresh
      // save supersedes dispatched work, but fold saves before dispatch together.
      if (!owner.intent || owner.intent.reason !== 'save' || owner.intent.status || runningForOwner) {
        owner.intent = { reason, due: now, retries: saveRetries };
      } else {
        owner.intent.due = Math.min(owner.intent.due, now);
        // A new save during retry delay is a fresh invalidation, not a failed retry.
        owner.intent.retries = saveRetries;
      }
      if (runningForOwner) active.controller.abort();
    }
    // Invalidate a same-owner rolling result before dispatching targeted work.
    // In particular, a save must not allow its pre-save result to publish.
    const rolling = this.#rolling;
    if (rolling && this.#isOwnerWork(rolling, key) && (reason === 'save' || rolling.work.slot.kind !== 'bindings')) rolling.controller.abort();
    this.#wake();
  }

  setBackground(enabled: boolean): void {
    if (this.#disposed || enabled === this.#background) return;
    this.#background = enabled;
    if (!enabled) {
      this.#clearTimer();
      this.#rolling?.controller.abort();
    }
    this.#wake();
  }

  suspend(): void {
    if (this.#disposed || this.#suspended) return;
    this.#suspended = true;
    this.#clearTimer();
    this.#rolling?.controller.abort();
    this.#targeted?.controller.abort();
  }

  resume(): void {
    if (this.#disposed || !this.#suspended) return;
    this.#suspended = false;
    const now = this.#clock.now();
    for (const slot of this.#inventory) if (slot.due === Infinity) slot.due = now + slot.interval;
    this.#wake();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#suspended = true;
    this.#clearTimer();
    this.#owners.clear();
    this.#subjectKey = this.#bindingOwnerKey = undefined;
    this.#rolling?.controller.abort();
    this.#targeted?.controller.abort();
  }

  #isOwnerWork({ work: { slot } }: Running, key: string) {
    return slot.key === key && slot.kind !== 'local' && slot.kind !== 'http' && this.#isCurrent(slot);
  }

  #isCurrent(slot: Slot) {
    switch (slot.kind) {
      case 'local': case 'http': return true;
      case 'bindings': return this.#owners.get(slot.key)?.bindings === slot;
      default: return this.#owners.get(slot.key)?.status[slot.kind] === slot;
    }
  }

  #clearTimer() {
    if (!this.#timer) return;
    this.#clock.clearTimer(this.#timer.handle);
    this.#timer = undefined;
  }

  #wake(due = this.#clock.now()) {
    if (this.#disposed || this.#suspended || this.#targeted || !Number.isFinite(due)) return;
    due = Math.max(due, this.#nextStart);
    if (this.#timer && this.#timer.due <= due) return;
    this.#clearTimer();
    this.#timer = { due, handle: this.#clock.setTimer(() => {
      this.#timer = undefined;
      this.#dispatch();
    }, Math.max(0, Math.ceil(due - this.#clock.now()))) };
  }

  #dispatch() {
    if (this.#disposed || this.#suspended || this.#targeted) return;
    const now = this.#clock.now();
    if (now < this.#nextStart) { this.#wake(this.#nextStart); return; }
    let nextDue = Infinity;
    let targeted: Work & { intent: Intent } | undefined;
    let discovery: Slot | undefined;
    let inspected: Slot | undefined;
    let routine: Slot | undefined;
    const focused = this.#subjectKey ? this.#owners.get(this.#subjectKey)?.bindings : undefined;
    let sharedRetry = false;
    const canRoll = this.#background && !this.#rolling;
    const ready = (slot: Slot, due = slot.due) => {
      nextDue = Math.min(nextDue, due);
      return due <= now;
    };

    for (const owner of this.#owners.values()) {
      const intent = owner.intent;
      if (intent) {
        const kind = intent.status?.[0];
        const slot = kind === undefined ? owner.bindings : owner.status[kind];
        if (this.#rolling?.work.slot === slot && !this.#rolling?.controller.signal.aborted) continue;
        if (slot && ready(slot, intent.due) && (!targeted || intent.due < targeted.intent.due)) {
          targeted = { slot, priority: intent.reason, intent };
        }
        // Do not read config/status again in the ordinary lanes while a targeted
        // round is queued or backing off after a restart.
        continue;
      }
      if (!canRoll) continue;
      for (const slot of [owner.bindings, owner.status.action, owner.status.event]) {
        if (!slot || !ready(slot)) continue;
        // Keep the admission deadline through a comparison's continuations:
        // focus must not steal a peer's turn between its probe and GETs.
        if (focused && focused !== slot && focused.cooldownDue === focused.due &&
          slot.cooldownDue === focused.due) sharedRetry = true;
        // A shared cooldown aligns deadlines. Break ties by the last actual
        // completion, not map insertion order or the last deferred dispatch.
        if (!routine || (slot.continuing && !routine.continuing) ||
          (!!slot.continuing === !!routine.continuing && (slot.due < routine.due ||
            (slot.due === routine.due && (slot.lastCompleted ?? -Infinity) < (routine.lastCompleted ?? -Infinity))))) routine = slot;
        const focus = slot.kind === 'bindings' ? this.#subjectKey : this.#bindingOwnerKey;
        if (slot.key === focus && (!inspected || slot.due < inspected.due)) inspected = slot;
      }
    }
    if (canRoll) {
      for (const slot of this.#inventory) {
        if (ready(slot) && (!discovery || slot.due < discovery.due)) discovery = slot;
      }
    }

    let work: Work | undefined;
    // Reserve a slot for overdue inventory/ordinary owners after a bounded
    // streak, so continuous focus changes or save traffic cannot starve them.
    const fair = this.#priorityStreak >= maxPriorityStreak;
    if (targeted && (!fair || !(discovery || routine))) work = targeted;
    else if (discovery) work = { slot: discovery, priority: 'background' };
    else if (inspected && !(sharedRetry && inspected === focused) && (!fair || !routine)) work = { slot: inspected, priority: 'inspector' };
    else if (routine) work = { slot: routine, priority: 'background' };
    if (!work) { this.#wake(nextDue); return; }

    this.#priorityStreak = work.priority === 'background' ? 0 : Math.min(maxPriorityStreak, this.#priorityStreak + 1);
    this.#nextStart = now + REFRESH_REQUEST_SPACING_MS;
    const active = { work, controller: new AbortController() };
    if (work.intent) {
      this.#targeted = active;
      // A cancelled rolling callback may never settle. Allow targeted work to
      // proceed, but do not start another rolling job until that callback exits.
      // Physical leases and admission still belong to the worker.
      this.#rolling?.controller.abort();
    } else this.#rolling = active;
    void this.#execute(active);
  }

  async #execute({ work: { slot, priority, intent }, controller: { signal } }: Running) {
    let outcome: RefreshOutcome = false;
    try {
      if (!signal.aborted) outcome = await this.#run({ key: slot.key, kind: slot.kind, priority }, signal);
    }
    catch { /* A thrown/rejected worker result is a failed attempt unless cancelled. */ }
    // Clear only this lane; settlement of preempted work cannot release the
    // other lane. Keep each lane occupied until its callback actually settles.
    if (intent) this.#targeted = undefined;
    else this.#rolling = undefined;
    if (!this.#disposed && !signal.aborted && this.#isCurrent(slot)) {
      const now = this.#clock.now();
      if (outcome === 'deferred' || outcome === 'continue') {
        slot.continuing = outcome === 'continue';
        slot.due = now + (outcome === 'continue' ? 0 : deferredDelay);
        if (!intent && outcome === 'deferred' && slot.kind === 'bindings') {
          const retryAt = this.#retryAt?.(slot.key) ?? 0;
          if (retryAt >= slot.due) slot.cooldownDue = slot.due = retryAt;
          else delete slot.cooldownDue;
        }
        if (intent && this.#owners.get(slot.key)?.intent === intent) {
          intent.due = slot.due;
          // Targeted continuations use the page token bucket. Physical
          // background starts still observe the transport's two-second lane.
          if (outcome === 'continue') this.#nextStart = now;
        }
        this.#wake();
        return;
      }
      delete slot.continuing;
      delete slot.cooldownDue;
      if (outcome === 'incomplete') {
        // An address limit cannot improve by retrying the same snapshot.
        // A new inventory revision or explicit request can re-enable work.
        slot.due = Infinity;
        const owner = this.#owners.get(slot.key);
        if (owner && (owner.intent === intent || (!intent && owner.intent?.reason === 'manual'))) delete owner.intent;
        this.#wake();
        return;
      }
      slot.lastCompleted = now;
      if (!intent && slot.kind === 'bindings') {
        const owner = this.#owners.get(slot.key);
        if (owner?.intent?.reason === 'manual') {
          owner.intent.status = outcome ? statusKinds.filter(kind => owner.status[kind]) : [];
          if (!owner.intent.status.length) delete owner.intent;
        }
      }
      const success = outcome;
      slot.failures = success ? 0 : Math.min(failureIntervals.length, slot.failures + 1);
      slot.due = now + (success ? slot.interval : retryDelay(slot));
      if (intent) {
        const owner = this.#owners.get(slot.key)!;
        if (owner.intent === intent) {
          if (intent.status) intent.status = intent.status.filter((kind) => kind !== slot.kind);
          else if (success) {
            if (priority === 'manual') owner.manualAfter = now + REFRESH_REQUEST_SPACING_MS;
            intent.status = statusKinds.filter((kind) => owner.status[kind]);
          } else if (intent.retries > 0) {
            const attempt = saveRetries - intent.retries;
            intent.retries -= 1;
            intent.due = now + jitter(slot, attempt, REFRESH_REQUEST_SPACING_MS * 2 ** attempt);
          } else intent.status = [];
          if (intent.status?.length === 0) delete owner.intent;
        }
      }
    }
    this.#wake();
  }
}

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createTopologyStartupShell, previewWaitMs } from '../src/experiments/konva-canvas/startup-shell';
import type { LayoutCommandResult } from '../src/experiments/konva-canvas/layout-proposal';
import { startRememberedLocalPreview, type PreviewCache } from '../src/experiments/konva-canvas/preview-coordinator';
import { createEnrichmentLimiter, type RemoteEnrichmentTiming } from '../src/experiments/konva-canvas/remote-enrichment';

function shellFor(query = '?source=local', navigationStartedAt = 1_000, bootTime = navigationStartedAt, waitMs = 0, markup?: string) {
  vi.useFakeTimers();
  vi.setSystemTime(bootTime);
  const doc = document;
  doc.documentElement.dataset.topologyRealMode = String(query.includes('source=local'));
  doc.body.innerHTML = markup ?? `
    <p><span data-fixture-summary aria-hidden="true"></span><span data-topology-short-summary></span><span data-topology-accessible-summary></span><span data-inventory-scope>HTTP advertisements only</span></p>
    <div data-topology-scrim><span class="topology-startup-bar"></span><p data-topology-status></p><button data-topology-show-now>Show now</button></div>
    <button data-topology-show-all hidden>Show all discovered</button>
    <button data-topology-arrange hidden>Arrange by connections</button>
    <p data-topology-layout-status></p>
    <p data-topology-layout-saving role="status" aria-live="polite"></p>
    <dialog data-topology-arrange-dialog><h2 id="topology-arrange-title">Arrange cards?</h2><form data-topology-arrange-form><div data-arrange-review><select data-arrange-review-policy><option value="automatic">Automatic</option><option value="balanced">Balanced</option></select></div><p data-topology-arrange-status></p><button type="submit" value="cancel" data-topology-arrange-cancel>Cancel</button><button type="submit" value="confirm" data-topology-arrange-confirm>Confirm</button><button type="submit" value="temporary" data-topology-arrange-temporary hidden>Apply without saving</button></form></dialog>
    <div data-topology-activity role="img" tabindex="0" hidden><span class="topology-activity-dot"></span><span class="topology-activity-tooltip" data-topology-activity-tooltip hidden></span><span data-topology-counts></span></div>
  `;
  const shell = createTopologyStartupShell(doc, window, navigationStartedAt, waitMs);
  const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
  let open = false;
  Object.defineProperty(dialog, 'open', { get: () => open, configurable: true });
  dialog.showModal = () => { open = true; };
  dialog.close = () => { open = false; };
  shell.setArrangePreflight(() => true);
  return { doc, shell };
}

const timing: RemoteEnrichmentTiming = {
  now: () => performance.now(), setTimer: (callback, delay) => window.setTimeout(callback, delay),
  clearTimer: (id) => window.clearTimeout(id), requestFrame: (callback) => window.setTimeout(callback, 16),
  cancelFrame: (id) => window.clearTimeout(id)
};
const flushArrangePreflight = async () => { await Promise.resolve(); await Promise.resolve(); };

async function rememberedShell(waitMs: number) {
  const html = await readFile(resolve(process.cwd(), 'topology-canvas.html'), 'utf8');
  const markup = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  const { doc, shell } = shellFor('?source=local', 1_000, 1_000, waitMs, markup);
  const generation = shell.generation;
  let finishCache!: (value: PreviewCache) => void;
  const cacheRead = new Promise<PreviewCache>((resolveCache) => { finishCache = resolveCache; });
  let finishScan!: () => void;
  const scanGate = new Promise<void>((resolveScan) => { finishScan = resolveScan; });
  let onDraw: (() => void) | undefined;
  const mountCached = vi.fn((_historical: unknown, drawn: () => void) => { onDraw = drawn; return true; });
  const settled = vi.spyOn(shell, 'settled');
  const run = startRememberedLocalPreview(shell, {
    progress(graph, batch) {
      shell.update({ discovered: graph.nodes.size, shown: 0, inspected: batch.counts.read, state: 'waiting' });
    },
    painted(source) { shell.painted(generation, source); },
    settled(empty, liveOutcome) {
      shell.settled({ liveOutcome, emptyConfirmed: empty === 'confirmed', failed: empty === 'unavailable', incomplete: empty === 'incomplete' });
    },
    failed: vi.fn()
  }, { timing, limiter: createEnrichmentLimiter(timing), readCache: () => cacheRead });
  run.attach({ connected: () => false, mountLive: vi.fn(() => false), mountCached, catchUp: vi.fn(), addHistory: vi.fn(), patch: vi.fn() });
  return {
    shell, settled, mountCached, scanGate, finishScan, paint: () => onDraw?.(),
    publishCache: () => finishCache({ observations: { cards: [{ key: 'simple:saved', name: 'Saved', lastSeenAt: 42 }], assignments: [] } }),
    scrim: doc.querySelector<HTMLElement>('[data-topology-scrim]')!,
    status: doc.querySelector<HTMLElement>('[data-topology-status]')!,
    liveRegion: doc.querySelector<HTMLElement>('[data-topology-map-status]')!,
    summary: doc.querySelector<HTMLElement>('[data-topology-short-summary]')!,
    activity: doc.querySelector<HTMLElement>('[data-topology-activity]')!
  };
}

describe('topology startup shell', () => {
  afterEach(() => { window.__topologyShowNowRequested = false; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('allows only the three benchmark budgets in an explicit comparison build', () => {
    for (const budget of [0, 1500, 3000]) expect(previewWaitMs('konva-preview-test', String(budget))).toBe(budget);
    expect(previewWaitMs('production', '1500')).toBe(0);
    expect(previewWaitMs('development', '3000')).toBe(0);
    expect(previewWaitMs('konva-preview-test', '15')).toBe(0);
  });

  it('sets one absolute 1.5-second deadline and releases on Show now', () => {
    const { doc, shell } = shellFor('?source=local', 1000, 1000, 1500);
    expect(shell.previewDeadline).toBe(2_500);
    const show = doc.querySelector('[data-topology-show-now]')!;
    let activated = 0;
    shell.on('show-now', () => { activated += 1; });
    show.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(shell.showNowRequested).toBe(true);
    expect(doc.querySelector<HTMLElement>('[data-topology-status]')!.textContent).toBe('Waiting for node data…');
    expect(doc.querySelector<HTMLButtonElement>('[data-topology-show-now]')!.hidden).toBe(true);
    expect(activated).toBe(1);
  });

  it('preserves an early click through delayed shell boot and expires from navigation timeOrigin', () => {
    window.__topologyShowNowRequested = true;
    const early = shellFor();
    expect(early.shell.released).toBe(true);
    expect(early.shell.releaseReason).toBe('show-now');
    expect(early.doc.querySelector<HTMLButtonElement>('[data-topology-show-now]')!.hidden).toBe(true);

    window.__topologyShowNowRequested = false;
    const late = shellFor('?source=local', 1_000, 10_000);
    expect(late.shell.previewDeadline).toBe(1_000); // default: no intentional delay
    expect(late.shell.released).toBe(true);
    expect(late.shell.releaseReason).toBe('deadline');
    expect(late.doc.querySelector('[data-topology-status]')!.textContent).toBe('Waiting for node data…');
  });

  it('anchors the startup budget to navigation timeOrigin in the HTML preflight', async () => {
    const html = await readFile(resolve(process.cwd(), 'topology-canvas.html'), 'utf8');
    expect(html).toContain('String(performance.timeOrigin)');
    expect(html).not.toContain('performance.timeOrigin + performance.now()');
  });

  it('retains scrim until current generation paints; stale paint cannot dismiss it', () => {
    const { doc, shell } = shellFor();
    shell.release('show-now');
    const oldGeneration = shell.generation;
    const currentGeneration = shell.setGeneration();
    expect(shell.painted(oldGeneration, 'cache')).toBe(false);
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(false);
    expect(shell.painted(currentGeneration)).toBe(true);
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(true);
  });

  it('keeps a compact focusable indicator with hover tooltip and accessible detailed counts', () => {
    const { doc, shell } = shellFor();
    shell.release('deadline');
    doc.querySelector<HTMLElement>('[data-fixture-summary]')!.textContent = '12 discovered · 5 shown · 4 inspected · 3 complete · 1 partial · 7 queued · 2 no-route · coverage limited · scheduler running';
    shell.update({ discovered: 12, shown: 5, inspected: 4, pending: 7, unsuccessful: 1, noRoute: 2, coverage: 'HTTP advertisements only' });
    const activity = doc.querySelector<HTMLElement>('[data-topology-activity]')!;
    expect(activity.hidden).toBe(false);
    expect(doc.querySelector('[data-topology-short-summary]')!.textContent).toBe('12 discovered · 5 shown');
    expect(activity.title).toBe('');
    expect(activity.getAttribute('aria-label')).toContain('2 without an advertised route');
    const tooltip = doc.querySelector<HTMLElement>('[data-topology-activity-tooltip]')!;
    expect(tooltip.textContent).toContain('12 discovered · 5 shown · 4 inspected');
    expect(tooltip.textContent).toContain('3 complete · 1 partial');
    expect(doc.querySelector('[data-topology-accessible-summary]')!.textContent).toContain('3 complete · 1 partial');
    expect(doc.querySelector('[data-inventory-scope]')!.textContent).toBe('HTTP advertisements only');
    vi.spyOn(activity, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, right: 30, bottom: 30 } as DOMRect);
    doc.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 15, clientY: 15 }));
    expect(tooltip.hidden).toBe(false); // Hover over the compact indicator reveals the count tooltip.
    doc.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 80 }));
    expect(tooltip.hidden).toBe(true);
    activity.focus();
    expect(doc.activeElement).toBe(activity);
    expect(tooltip.hidden).toBe(false);
    shell.settled({ incomplete: true });
    expect(doc.querySelector('[data-topology-short-summary]')!.textContent).toBe('12 discovered · 5 shown · Coverage limited');
    expect(activity.hidden).toBe(true);
  });

  it.each([
    [{ emptyConfirmed: true }, 'No nodes found'],
    [{ failed: true }, 'Discovery unavailable'],
    [{ incomplete: true }, 'No nodes found · coverage incomplete']
  ])('distinguishes terminal empty state %j', (result, expected) => {
    const { doc, shell } = shellFor();
    shell.settled(result);
    expect(doc.querySelector('[data-topology-status]')!.textContent).toBe(expected);
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(false);
    expect(doc.querySelector<HTMLElement>('.topology-startup-bar')!.hidden).toBe(true);
  });

  it('keeps live discovery diagnostics and saved-map counts available after a cached preview settles', () => {
    const { doc, shell } = shellFor();
    const details = '0 discovered · 2 shown · 0 live cards · 2 last-known cards · Live discovery: 0 nodes · local inventory unavailable · HTTP inventory failed · coverage limited · scheduler settled';
    doc.querySelector<HTMLElement>('[data-fixture-summary]')!.textContent = details;
    shell.painted(shell.generation, 'cache');
    shell.settled({ liveOutcome: 'unavailable' });
    const compact = doc.querySelector<HTMLElement>('[data-topology-short-summary]')!;
    expect(compact.textContent).toBe('Last-known map — Live discovery unavailable');
    expect(compact.title).toBe(details);
    expect(doc.querySelector('[data-topology-accessible-summary]')!.textContent).toContain(details);
  });

  it('never reopens the scrim after a cached draw even if settlement supplies no flags and live discovery is zero', () => {
    const { doc, shell } = shellFor();
    shell.painted(shell.generation, 'cache');
    shell.settled({});
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(true);
    expect(doc.querySelector('[data-topology-short-summary]')!.textContent).toBe('Last-known map — Live check finished');
  });

  it.each([
    [1_500, 'cache-ready', { nodes: {} }, [], 'No current nodes found in this scan'],
    [0, 'deadline', null, null, 'Live discovery unavailable'],
    [0, 'deadline', { nodes: { bad: false } }, [], 'Live coverage incomplete']
  ] as const)('keeps a cached paint on screen after real coordinator settlement (%s ms, %s)', async (budget, reason, local, remote, outcome) => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    const test = await rememberedShell(budget);
    fetcher.mockImplementation(async (url) => {
      await test.scanGate;
      return Response.json(String(url) === '/REST' ? local : remote);
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    test.publishCache();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.shell.releaseReason).toBe(reason);
    expect(test.mountCached).toHaveBeenCalledTimes(1);
    expect(test.scrim.hidden).toBe(false);
    expect(test.liveRegion.textContent).toBe('');
    expect(test.liveRegion.getAttribute('role')).toBe('status');
    expect(test.liveRegion.getAttribute('aria-live')).toBe('polite');
    expect(test.scrim.contains(test.liveRegion)).toBe(false);
    test.paint();
    expect(test.scrim.hidden).toBe(true);
    expect(test.summary.textContent).toBe('Last-known map — Checking');
    expect(test.liveRegion.textContent).toBe(test.summary.textContent);
    expect(test.activity.getAttribute('aria-label')).toContain('0 discovered live');
    expect(test.activity.getAttribute('aria-label')).not.toContain('0 shown');

    test.finishScan();
    await vi.advanceTimersByTimeAsync(100);
    expect(test.settled).toHaveBeenCalledTimes(1);
    expect(test.scrim.hidden).toBe(true);
    expect(test.summary.textContent).toBe(`Last-known map — ${outcome}`);
    expect(test.liveRegion.textContent).toBe(test.summary.textContent);
  });

  it('replaces a genuinely empty terminal scrim when cache paints late, without a second settlement', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => Response.json(String(url) === '/REST' ? { nodes: {} } : [])));
    const test = await rememberedShell(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(test.status.textContent).toBe('No nodes found');
    expect(test.scrim.hidden).toBe(false);
    expect(test.mountCached).not.toHaveBeenCalled();

    test.publishCache();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.scrim.hidden).toBe(false);
    test.paint();
    expect(test.scrim.hidden).toBe(true);
    expect(test.liveRegion.textContent).toBe('Last-known map — No current nodes found in this scan');
    expect(test.settled).toHaveBeenCalledTimes(1);
  });

  it('keeps synthetic mode network-neutral and hides all real-mode startup controls', () => {
    const { doc, shell } = shellFor('?nodes=450');
    expect(shell.isRealMode).toBe(false);
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(true);
    shell.update({ discovered: 450, shown: 9, inspected: 1 });
    shell.setControls({ showAll: true, arrange: true });
    expect(doc.querySelector<HTMLButtonElement>('[data-topology-show-all]')!.hidden).toBe(true);
    expect(doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.hidden).toBe(true);
  });

  it('keeps the already-painted scene visible on retained-document return', () => {
    const { doc, shell } = shellFor();
    shell.painted();
    const generation = shell.generation;
    shell.retain();
    expect(shell.generation).toBe(generation + 1);
    expect(doc.querySelector<HTMLElement>('[data-topology-scrim]')!.hidden).toBe(true);
    expect(doc.querySelector<HTMLElement>('[data-topology-activity]')!.hidden).toBe(true);
  });

  function layoutAttempt() {
    let finish!: (value: LayoutCommandResult) => void;
    const result = new Promise<LayoutCommandResult>(resolve => { finish = resolve; });
    return { finish, commit: vi.fn(() => result) };
  }

  it.each([false, true])('runs a quiet layout attempt immediately with timed nonmodal feedback (slow: %s)', async slow => {
    const { doc, shell } = shellFor();
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    const modal = vi.spyOn(dialog, 'showModal');
    const status = doc.querySelector<HTMLElement>('[data-topology-layout-saving]')!;
    const arrange = doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!;
    const attempt = layoutAttempt();
    arrange.focus();
    expect(shell.saveGroupLayout(attempt.commit, 'move')).toBe(true);
    expect(attempt.commit).toHaveBeenCalledExactlyOnceWith(false);
    expect(shell.saveGroupLayout(attempt.commit, 'arrange')).toBe(false);
    arrange.click();
    await vi.advanceTimersByTimeAsync(249);
    expect(status.textContent).toBe('');
    if (slow) {
      await vi.advanceTimersByTimeAsync(1);
      expect(status.textContent).toBe('Saving layout…');
      expect(status.dataset.slow).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1750);
      expect(status.dataset.slow).toBe('true');
    }
    attempt.finish({ status: 'committed', revision: 1 });
    await vi.advanceTimersByTimeAsync(2100);
    expect(status.textContent).toBe('');
    expect(status.dataset.slow).toBeUndefined();
    expect(modal).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(arrange);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens recovery only for a current failure and revalidates Retry without reopening the dialog', async () => {
    const { doc, shell } = shellFor();
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    const modal = vi.spyOn(dialog, 'showModal');
    const confirm = dialog.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]')!;
    const temporary = dialog.querySelector<HTMLButtonElement>('[data-topology-arrange-temporary]')!;
    const commit = vi.fn<(temporary: boolean) => Promise<LayoutCommandResult>>()
      .mockResolvedValueOnce({ status: 'failed', warning: { code: 'quota', section: 'storage' } })
      .mockResolvedValueOnce({ status: 'conflict' });
    expect(shell.saveGroupLayout(commit, 'arrange')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(modal).toHaveBeenCalledOnce();
    expect(doc.getElementById('topology-arrange-title')?.textContent).toBe('Undo Arrange');
    expect(confirm.textContent).toBe('Retry');
    expect(temporary.hidden).toBe(false);
    confirm.click();
    confirm.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(commit.mock.calls).toEqual([[false], [false]]);
    expect(modal).toHaveBeenCalledOnce();
    expect(dialog.textContent).toContain('export this layout');
    expect(confirm.hidden && temporary.hidden).toBe(true);
    temporary.click(); // Hidden is not an authorization check.
    expect(commit).toHaveBeenCalledTimes(2);
    dialog.querySelector<HTMLButtonElement>('[data-topology-arrange-cancel]')!.click();
    expect(dialog.open).toBe(false);
  });

  it('freezes feedback without releasing a running attempt or revealing stale recovery', async () => {
    const { doc, shell } = shellFor();
    const attempt = layoutAttempt();
    const status = doc.querySelector<HTMLElement>('[data-topology-layout-saving]')!;
    shell.saveGroupLayout(attempt.commit);
    await vi.advanceTimersByTimeAsync(250);
    expect(status.textContent).toBe('Saving layout…');
    shell.setLayoutFrozen(true);
    shell.setLayoutFrozen(false);
    expect(status.textContent).toBe('');
    expect(shell.saveGroupLayout(attempt.commit)).toBe(false);
    attempt.finish({ status: 'failed', warning: { code: 'unavailable', section: 'storage' } });
    await vi.advanceTimersByTimeAsync(2100);
    expect(doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!.open).toBe(false);
    expect(status.dataset.slow).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['Cancel', 'successful Retry', 'failed Retry across freeze/resume'])('enables the next Arrange policy after %s', async recovery => {
    const { doc, shell } = shellFor();
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    const picker = dialog.querySelector<HTMLSelectElement>('[data-arrange-review-policy]')!;
    const quota = { status: 'failed', warning: { code: 'quota', section: 'storage' } } as const;
    const retry = layoutAttempt();
    const undoCommit = vi.fn<(temporary: boolean) => Promise<LayoutCommandResult>>()
      .mockResolvedValueOnce(quota).mockImplementationOnce(retry.commit);
    const arrangeCommit = vi.fn(async () => ({ status: 'committed', revision: 3 }) as const);
    const policy = vi.fn();
    const preflight = vi.fn(() => true);
    shell.setArrangePreflight(preflight);
    shell.setArrangeCommit(arrangeCommit);
    shell.onArrangePolicy(policy);
    shell.saveGroupLayout(undoCommit, 'move');
    await vi.advanceTimersByTimeAsync(0);
    expect(dialog.open).toBe(true);
    expect(picker.disabled).toBe(true);
    if (recovery === 'Cancel') dialog.querySelector<HTMLButtonElement>('[data-topology-arrange-cancel]')!.click();
    else {
      dialog.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]')!.click();
      expect(retry.commit).toHaveBeenCalledOnce();
      if (recovery === 'successful Retry') retry.finish({ status: 'committed', revision: 2 });
      else {
        shell.setLayoutFrozen(true);
        shell.setLayoutFrozen(false);
        retry.finish(quota);
      }
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(dialog.open).toBe(false);

    doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.click();
    await flushArrangePreflight();
    expect(dialog.open).toBe(true);
    expect(picker.disabled).toBe(false);
    picker.value = 'balanced';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await flushArrangePreflight();
    expect(policy).toHaveBeenCalledExactlyOnceWith('balanced');
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(arrangeCommit).not.toHaveBeenCalled();
  });

  it('ignores a disposed generation completing while a new generation owns feedback', async () => {
    const { doc, shell } = shellFor();
    const old = layoutAttempt(), current = layoutAttempt();
    const status = doc.querySelector<HTMLElement>('[data-topology-layout-saving]')!;
    shell.saveGroupLayout(old.commit);
    shell.setGeneration();
    expect(vi.getTimerCount()).toBe(0);
    shell.saveGroupLayout(current.commit);
    await vi.advanceTimersByTimeAsync(250);
    old.finish({ status: 'failed', warning: { code: 'quota', section: 'storage' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(status.textContent).toBe('Saving layout…');
    expect(shell.saveGroupLayout(current.commit)).toBe(false);
    current.finish({ status: 'committed', revision: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(status.textContent).toBe('');
    expect(doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!.open).toBe(false);
  });

  it('preflights Arrange and emits only after explicit confirmation', async () => {
    const { doc, shell } = shellFor();
    shell.update({ discovered: 12, shown: 5, inspected: 3 });
    expect(doc.querySelector<HTMLButtonElement>('[data-topology-show-all]')!.hidden).toBe(false);
    expect(doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.hidden).toBe(false);
    const reveal = vi.fn();
    const arrange = vi.fn();
    shell.on('show-all-discovered', reveal);
    shell.on('arrange-by-connections', arrange);
    doc.querySelector<HTMLButtonElement>('[data-topology-show-all]')!.click();
    const button = doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!;
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    button.click();
    expect(dialog.open).toBe(true);
    await flushArrangePreflight();
    expect(reveal).toHaveBeenCalledOnce();
    expect(arrange).not.toHaveBeenCalled();
    const form = doc.querySelector<HTMLFormElement>('[data-topology-arrange-form]')!;
    const cancel = doc.querySelector<HTMLButtonElement>('[data-topology-arrange-cancel]')!;
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: cancel }));
    expect(dialog.open).toBe(false);
    expect(doc.activeElement).toBe(button);
    expect(arrange).not.toHaveBeenCalled();
    button.click();
    await flushArrangePreflight();
    const confirm = doc.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]')!;
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: confirm }));
    expect(arrange).toHaveBeenCalledOnce();
    expect(doc.activeElement).toBe(button);
    expect(dialog.open).toBe(false);
  });

  it('Escape cancellation restores focus without arranging', () => {
    const { doc, shell } = shellFor();
    shell.update({ discovered: 1, shown: 1, inspected: 1 });
    const arrange = vi.fn();
    shell.on('arrange-by-connections', arrange);
    const button = doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!;
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    button.click();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    dialog.close();
    expect(doc.activeElement).toBe(button);
    expect(arrange).not.toHaveBeenCalled();
  });

  it('allows Cancel submission while preflight is still pending', async () => {
    const { doc, shell } = shellFor();
    shell.update({ discovered: 1, shown: 1, inspected: 1 });
    let signal: AbortSignal | undefined;
    shell.setArrangePreflight(abortSignal => {
      signal = abortSignal;
      return new Promise<boolean>(resolve => abortSignal.addEventListener('abort', () => resolve(false), { once: true }));
    });
    doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.click();
    await flushArrangePreflight();
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    expect(dialog.open).toBe(true);
    doc.querySelector<HTMLButtonElement>('[data-topology-arrange-cancel]')!.click();
    expect(signal?.aborted).toBe(true);
    expect(dialog.open).toBe(false);
  });

  it('does not keep a no-op preflight open, stale generation, or changed plan', async () => {
    const { doc, shell } = shellFor();
    shell.update({ discovered: 1, shown: 1, inspected: 1 });
    const arrange = vi.fn();
    shell.on('arrange-by-connections', arrange);
    const button = doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!;
    const dialog = doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!;
    shell.setArrangePreflight(() => false);
    button.click();
    await flushArrangePreflight();
    expect(dialog.open).toBe(false);
    expect(doc.querySelector('[data-topology-arrange-status]')?.textContent).toBe('');
    expect(doc.querySelector('[data-topology-layout-status]')?.textContent).toBe('No safe layout change proposed.');
    shell.setArrangePreflight(() => true);
    button.click();
    expect(dialog.open).toBe(true);
    await flushArrangePreflight();
    shell.setGeneration();
    const confirm = doc.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]')!;
    doc.querySelector<HTMLFormElement>('[data-topology-arrange-form]')!.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: confirm }));
    expect(dialog.open).toBe(false);
    expect(arrange).not.toHaveBeenCalled();
    let canMove = true;
    shell.setArrangePreflight(() => true, () => canMove);
    button.click();
    expect(dialog.open).toBe(true);
    await flushArrangePreflight();
    canMove = false;
    doc.querySelector<HTMLFormElement>('[data-topology-arrange-form]')!.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: confirm }));
    expect(dialog.open).toBe(false);
    expect(arrange).not.toHaveBeenCalled();
  });

  it.each(['local', 'remembered'] as const)('rejects a changed graph in the %s renderer without replacing its preflight', async rendererMode => {
    const { doc, shell } = shellFor();
    shell.update({ discovered: 2, shown: 2, inspected: 2 });
    let graph = [`${rendererMode}:A`, `${rendererMode}:B`];
    let preflightGraph = '';
    const preflight = vi.fn(() => true);
    const validate = vi.fn(() => graph.join('|') === preflightGraph);
    const arrange = vi.fn();
    shell.setArrangePreflight(() => { preflightGraph = graph.join('|'); return preflight(); }, validate);
    shell.on('arrange-by-connections', arrange);
    const button = doc.querySelector<HTMLButtonElement>('[data-topology-arrange]')!;
    button.click();
    await flushArrangePreflight();
    expect(preflight).toHaveBeenCalledTimes(1);
    graph = [`${rendererMode}:A`, `${rendererMode}:C`];
    const confirm = doc.querySelector<HTMLButtonElement>('[data-topology-arrange-confirm]')!;
    doc.querySelector<HTMLFormElement>('[data-topology-arrange-form]')!.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: confirm }));
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(arrange).not.toHaveBeenCalled();
    expect(doc.querySelector<HTMLDialogElement>('[data-topology-arrange-dialog]')!.open).toBe(false);
  });

  it('uses a pointer-pass-through indicator and static reduced-motion treatment', async () => {
    const css = await readFile(resolve(process.cwd(), 'src/experiments/konva-canvas/style.css'), 'utf8');
    expect(css).toMatch(/\.topology-activity\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(/\.topology-activity-dot\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(/\.topology-activity-tooltip\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)[\s\S]*?\.topology-startup-bar::after, \.topology-activity-dot\s*\{\s*animation:\s*none;/);
  });
});

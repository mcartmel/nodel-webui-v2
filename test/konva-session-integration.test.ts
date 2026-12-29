// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import '../src/experiments/konva-canvas/topology-map.css';
import type Konva from 'konva';
import { cardHeight, NODE_WIDTH, type FixtureNode } from '../src/experiments/konva-canvas/fixture';
import { buildLocalGraph, prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';
import { pendingLocalCardReservations, restoreInitialLocalCards, restoreLateLocalCard } from '../src/experiments/konva-canvas/local-placement';
import { localCardId, projectLocalGraph } from '../src/experiments/konva-canvas/local-projection';
import { sessionLayoutStorageKey, type SessionCamera } from '../src/experiments/konva-canvas/session-layout';
import { javaSimpleNameKey } from '../src/experiments/konva-canvas/local-simple-name';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';
import type { LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import type { LocalSnapshot } from '../src/experiments/konva-canvas/local-snapshot';
import type { TopologyStartupShell } from '../src/experiments/konva-canvas/startup-shell';

vi.mock('konva', async () => ({ default: (await import('konva/lib/index.js')).default }));

const key = () => sessionLayoutStorageKey(window.location.pathname)!;
type Layout = { version: number; camera: SessionCamera; cards: [string, number, number, boolean][] };
const layout = (): Layout => JSON.parse(window.sessionStorage.getItem(key()) ?? 'null') as Layout;
const writeLayout = (data: Pick<Layout, 'camera' | 'cards'>) => window.sessionStorage.setItem(key(), JSON.stringify({ version: 1, ...data }));
const graphFor = (...names: string[]) => buildLocalGraph({ locals: names.map(name => ({ name, readState: 'read' })) });
const idFor = (name: string) => localCardId([...graphFor(name).nodes.keys()][0]!);
const pending = (x: number, y: number, pinned = false) => ({ x, y, pinned });
const card = (id: string, x: number, y: number): FixtureNode => ({ id, name: id, x, y, width: NODE_WIDTH, ports: [] });
const batch = (state: RemoteEnrichmentBatch<LocalGraph>['inventory']['state'], finish?: 'complete', localSnapshot?: LocalSnapshot): RemoteEnrichmentBatch<LocalGraph> => ({
  discoveries: [], results: [], paused: false,
  inventory: { coverage: 'HTTP advertisements only', local: 'known', state, rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
  counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 },
  ...(finish ? { finish } : {}), ...(localSnapshot ? { localSnapshot } : {})
});
const addOwner = (name: string) => batch('pending', undefined, { owners: [{ name, key: javaSimpleNameKey(name), status: 'unread', reason: 'unfinished' }] });

describe('session restore placement integration', () => {
  it('reserves unmounted anchors without creating cards, even if nothing in the first batch matches', () => {
    const first = card('new', 500, 500);
    const cards = [first];
    const saved = new Map([['late', pending(500, 500, true)]]);
    const pins = new Set<string>();
    expect(restoreInitialLocalCards(cards, saved, pins)).toBe(true);
    expect(cards).toEqual([first]);
    expect(first).toMatchObject({ x: 500, y: 500 - cardHeight(first) });
    expect(saved.has('late')).toBe(true);
    expect(pins.size).toBe(0);
    const late = card('late', 800, 0);
    restoreLateLocalCard(late, saved.get('late'), cards, pins);
    expect(late).toMatchObject({ x: 500, y: 500 });
    expect(pins).toEqual(new Set(['late']));
  });

  it('preserves intentional late pin overlaps, and moves conflicting autos nearest to their saved coordinates', () => {
    const pinned = card('first', 100, 200);
    const late = card('late', 4_000, 4_000);
    const pins = new Set([pinned.id]);
    restoreLateLocalCard(late, pending(110, 210, true), [pinned], pins);
    expect(late).toMatchObject({ x: 110, y: 210 });
    expect(pins).toEqual(new Set(['first', 'late']));
    const fresh = card('auto', 4_000, 4_000);
    const remaining = new Map([['other-reserved', pending(100, 200 - 2 * cardHeight(pinned), true)]]);
    restoreLateLocalCard(fresh, pending(101, 201), [late, pinned], pins,
      pendingLocalCardReservations(remaining, new Map([['other-reserved', 2 * cardHeight(pinned)]])));
    expect(fresh).toMatchObject({ x: 101, y: 210 + cardHeight(late) });
    expect(pins.has(fresh.id)).toBe(false);
  });

  it('searches side boundaries when they are closer than a vertical fallback', () => {
    const pinned = card('pin', 200, 200);
    const auto = card('auto', 4_000, 1_000);
    const saved = new Map([['pin', pending(200, 200, true)], ['auto', pending(200 + NODE_WIDTH - 1, 225)]]);
    restoreInitialLocalCards([auto, pinned], saved, new Set());
    expect(auto).toMatchObject({ x: 200 + NODE_WIDTH, y: 225 });
  });

  it('reserves a later compatible auto before repairing an earlier incompatible one', () => {
    const cards = ['pin', 'a', 'b'].map(id => card(id, 0, 0));
    restoreInitialLocalCards(cards, new Map([['pin', pending(0, 0, true)], ['a', pending(NODE_WIDTH - 1, 0)],
      ['b', pending(NODE_WIDTH, 0)]]), new Set());
    expect(cards[2]).toMatchObject({ x: NODE_WIDTH, y: 0 });
    expect(cards[1]).not.toMatchObject({ x: NODE_WIDTH, y: 0 });
  });

  it('repairs only mounted automatic cards hit by an unexpectedly larger late pin', () => {
    const old = card('already-auto', 100, 190);
    const active = card('dragging', 100, 185);
    const far = card('unaffected', 3_000, 0);
    const late = { ...card('late', 0, 0), ports: Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`, label: `p${i}`, direction: 'out' as const, side: 'right' as const
    })) };
    const pins = new Set<string>();
    const moved = restoreLateLocalCard(late, pending(100, 85, true), [old, active, far], pins, [], id => id !== active.id);
    expect(late).toMatchObject({ x: 100, y: 85 });
    expect(moved).toEqual(new Map([[old.id, { x: 100, y: 85 + cardHeight(late) }]]));
    expect(old).toMatchObject({ x: 100, y: 190 });
  });
});

describe('live canvas session integration', () => {
  let width: number;
  let height: number;
  let resize: ResizeObserverCallback;
  let elementFromPointDescriptor: PropertyDescriptor | undefined;
  const resizeTo = (w: number, h: number) => {
    width = w; height = h;
    resize([{ contentRect: new DOMRect(0, 0, w, h) }] as ResizeObserverEntry[], {} as ResizeObserver);
  };
  const hide = () => document.dispatchEvent(new Event('visibilitychange'));
  const click = (view: string) => document.querySelector<HTMLButtonElement>(`[data-view="${view}"]`)!.click();

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    width = 0; height = 0;
    window.history.replaceState(null, '', '/topology-canvas.html?source=local');
    document.body.innerHTML = '<main id="diagram"><p class="canvas-failure"></p><button data-view="zoom-in"></button><button data-view="reset"></button></main>';
    window.sessionStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, height));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    elementFromPointDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() { /* driven by resizeTo */ }
      disconnect() { /* no native observer */ }
    });
    // Run real Konva scene/event code without rasterising pixels in jsdom.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({
      measureText: (text: string) => ({ width: 7 * text.length }),
      getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4) })
    }, { get: (target, prop): unknown => (Reflect.get(target, prop) as unknown) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    if (elementFromPointDescriptor) Object.defineProperty(document, 'elementFromPoint', elementFromPointDescriptor);
    else Reflect.deleteProperty(document, 'elementFromPoint');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const startupShell = () => ({ generation: 1, releaseReason: 'deadline', on: () => () => {}, update: () => {}, setControls: () => {},
      setArrangePreflight: () => {}, setArrangeCommit: () => {}, setArrangePolicy: () => {},
      onArrangePolicy: () => {}, onArrangeApplied: () => {} } as unknown as TopologyStartupShell);

  async function mount(graph: LocalGraph) {
    const { createLocalRenderer } = await import('../src/experiments/konva-canvas/main');
    const Konva = (await import('konva')).default;
    const shell = startupShell();
    const view = await createLocalRenderer(shell);
    expect(view.renderer.mount(graph, () => {})).toBe(true);
    return { view, stage: Konva.stages.at(-1)!, advanceGeneration: () => { Object.assign(shell, { generation: shell.generation + 1 }); } };
  }

  it('flushes pending edits to their original pathname when disposed after navigation', async () => {
    const previous = key();
    const destination = '/different-topology.html';
    const next = sessionLayoutStorageKey(destination)!;
    const sentinel = JSON.stringify({ version: 1, cards: [], camera: { cx: 70, cy: 80, scale: 0.4 } });
    window.sessionStorage.setItem(next, sentinel);
    writeLayout({ camera: { cx: 250, cy: 75, scale: 0.8 }, cards: [[idFor('First'), 40, 40, true]] });
    const { view } = await mount(graphFor('First'));
    resizeTo(900, 700);
    click('zoom-in');
    expect(layout().camera.scale).toBe(0.8);

    window.history.replaceState(null, '', destination);
    view.dispose();

    expect(window.sessionStorage.getItem(next)).toBe(sentinel);
    const saved = JSON.parse(window.sessionStorage.getItem(previous)!) as Layout;
    expect(saved.camera.scale).toBeCloseTo(0.92);
    expect(saved.cards).toContainEqual([idFor('First'), 40, 40, true]);
  });

  it('does not read a replacement pathname at first mount or write view preferences there', async () => {
    const { createCanvasRenderer } = await import('../src/experiments/konva-canvas/main');
    const root = document.querySelector<HTMLElement>('#diagram')!;
    root.insertAdjacentHTML('beforeend', `<fieldset data-wire-visibility>
      <input type="radio" name="vis" data-wire-visibility-choice value="all">
      <input type="radio" name="vis" data-wire-visibility-choice value="hidden">
    </fieldset>`);
    const renderer = createCanvasRenderer(root, { localMode: true });
    writeLayout({ camera: { cx: 250, cy: 75, scale: 0.8 }, cards: [[idFor('First'), 40, 40, true]] });
    const destination = '/different-topology.html';
    const preferenceKey = `nodel.konva.view.v1:${window.location.origin}${destination}`;
    const sentinel = '{"wireVisibility":"selected","nodeDetail":"full"}';
    try {
      window.history.replaceState(null, '', destination);
      window.localStorage.setItem(preferenceKey, sentinel);
      writeLayout({ camera: { cx: -500, cy: 400, scale: 1.1 }, cards: [[idFor('First'), -2, -3, true]] });
      const view = await renderer.createLocalRenderer(startupShell());
      expect(view.backup.snapshot().layout.camera?.scale).toBe(0.8);
      expect(view.renderer.mount(graphFor('First'), () => {})).toBe(true);
      resizeTo(900, 700);
      expect(view.backup.snapshot().layout.camera?.scale).toBe(0.8);
      const all = root.querySelector<HTMLInputElement>('[value="all"]')!;
      const hidden = root.querySelector<HTMLInputElement>('[value="hidden"]')!;
      expect(all.checked).toBe(true);
      hidden.checked = true;
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
      expect(window.localStorage.getItem(preferenceKey)).toBe(sentinel);
    } finally {
      renderer.dispose();
      window.localStorage.removeItem(preferenceKey);
    }
  });

  it('mounts and removes only its own saved-map controls across remount', async () => {
    const [{ createCanvasRenderer }, { RememberedViewState }, { RememberedScanEvidence }] = await Promise.all([
      import('../src/experiments/konva-canvas/main'), import('../src/experiments/konva-canvas/remembered-view-state'),
      import('../src/experiments/konva-canvas/remembered-map-evidence')
    ]);
    document.body.innerHTML = `<header class="experiment-header" id="unrelated"></header>
      <main><header class="experiment-header"></header><div id="diagram"></div>
      <section data-topology-info></section><section data-device-map hidden><div data-clear-slot></div></section></main>`;
    const root = document.querySelector('main')!;
    for (let mount = 0; mount < 2; mount++) {
      const renderer = createCanvasRenderer(root, { localMode: true, hosted: true });
      try {
        const key = root.querySelector<HTMLButtonElement>('.canvas-map-key-trigger')!;
        expect(key.getAttribute('aria-expanded')).toBe('false');
        expect(root.querySelector('[data-topology-info]')!.childElementCount).toBe(0);
        renderer.createRememberedLocalRenderer(startupShell(), new RememberedViewState(), new RememberedScanEvidence(), () => []);
        expect(root.querySelectorAll('.canvas-bottom-left-warnings .canvas-saved-map-controls')).toHaveLength(1);
        expect(document.querySelector('#unrelated')!.childElementCount).toBe(0);
        expect(root.querySelector('[data-topology-info]')!.childElementCount).toBe(0);
        expect(root.querySelector('[data-clear-slot]')!.childElementCount).toBe(1);
        expect(root.querySelector('[data-device-map]')!.hasAttribute('hidden')).toBe(false);
        key.click();
        renderer.suspend();
        renderer.resume();
        expect(key.getAttribute('aria-expanded')).toBe('true');
      } finally { renderer.dispose(); }
      expect(root.querySelector('.canvas-bottom-left-stack, .canvas-saved-map-controls, [data-remembered-confirmation]')).toBeNull();
      expect(root.querySelector('[data-topology-info]')!.childElementCount).toBe(0);
      expect(root.querySelector('[data-clear-slot]')!.childElementCount).toBe(0);
      expect(root.querySelector('[data-device-map]')!.hasAttribute('hidden')).toBe(true);
    }
    const synthetic = createCanvasRenderer(root, { localMode: false });
    try {
      expect(root.querySelector('.canvas-map-key, .canvas-bottom-left-stack')).toBeNull();
      expect(root.querySelector('[data-topology-info]')!.childElementCount).toBe(0);
    } finally { synthetic.dispose(); }
  });

  async function mountBeforeRead(hosted: boolean) {
    const [{ createCanvasRenderer }, { RememberedViewState }, { RememberedScanEvidence }, { createMemoryRememberedAdapter }] = await Promise.all([
      import('../src/experiments/konva-canvas/main'), import('../src/experiments/konva-canvas/remembered-view-state'),
      import('../src/experiments/konva-canvas/remembered-map-evidence'), import('../src/experiments/konva-canvas/remembered-map-adapter')
    ]);
    const Konva = (await import('konva')).default;
    const adapter = createMemoryRememberedAdapter();
    const read = adapter.read;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(adapter, 'read').mockImplementationOnce(async (...args) => { await gate; return read(...args); });
    const write = vi.spyOn(adapter, 'write');
    const state = new RememberedViewState();
    const reading = state.read(new AbortController().signal, adapter);
    const root = document.querySelector<HTMLElement>('#diagram')!;
    const renderer = createCanvasRenderer(root, { localMode: true, hosted });
    onTestFinished(() => { renderer.dispose(); release(); });
    const shell = startupShell();
    let saving: ReturnType<Parameters<TopologyStartupShell['saveGroupLayout']>[0]> | undefined;
    shell.saveGroupLayout = commit => { saving = commit(false); return true; };
    const view = renderer.createRememberedLocalRenderer(shell, state, new RememberedScanEvidence(), () => []);
    expect(view.renderer.mountLive(graphFor('First'), () => {})).toBe(true);
    resizeTo(900, 700);
    view.painted();
    expect(state.loading).toBe(true);
    const stage = Konva.stages.at(-1)!;
    const finishRead = async () => { release(); await reading; };
    const remount = async () => {
      const replacement = new RememberedViewState();
      const next = createCanvasRenderer(root, { localMode: true, hosted });
      onTestFinished(() => next.dispose());
      await replacement.read(new AbortController().signal, adapter);
      const nextView = next.createRememberedLocalRenderer(startupShell(), replacement, new RememberedScanEvidence(), () => []);
      expect(nextView.renderer.mountLive(graphFor('First'), () => {})).toBe(true);
      return Konva.stages.at(-1)!;
    };
    const card = stage.findOne('.topology-card')!;
    const origin = card.position();
    const destination = { x: origin.x + 93, y: origin.y + 47 };
    const move = () => {
      card.fire('dragstart', { target: card });
      card.position(destination);
      card.fire('dragend', { target: card });
      return saving;
    };
    return { root, renderer, stage, state, write, finishRead, remount, card, origin, destination, move };
  }

  it('keeps hosted inspection available while blocking moves during readback', async () => {
    const { root, renderer, stage, write, finishRead, move, state } = await mountBeforeRead(true);
    const before = state.snapshot();
    expect(move()).toBeUndefined();
    expect(state.snapshot()).toEqual(before);
    expect(root.querySelector('.canvas-saved-map-controls')?.textContent).toContain('Layout edits are paused');
    stage.container().focus();
    const key = new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true });
    stage.container().dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(root.querySelector('#topology-binding-chooser:not([hidden])')?.textContent).toContain('First');
    renderer.suspend();
    renderer.dispose();
    await finishRead();
    await vi.advanceTimersByTimeAsync(1500);
    expect(write).not.toHaveBeenCalled();
  });

  it('commits an ordinary hosted move before publishing and restores it on same-document remount before debounce', async () => {
    const { renderer, card, move, origin, destination, write, finishRead, remount } = await mountBeforeRead(true);
    await finishRead();
    const saving = move();
    expect(card.position()).toEqual(origin);
    expect(await saving).toMatchObject({ status: 'committed' });
    expect(card.position()).toEqual(destination);
    expect(write).toHaveBeenCalledTimes(1);
    renderer.suspend();
    renderer.dispose();
    expect((await remount()).findOne('.topology-card')!.position()).toEqual(destination);
  });

  it('does not publish or carry a hosted move across disposal before its commit', async () => {
    const { renderer, move, origin, write, finishRead, remount } = await mountBeforeRead(true);
    await finishRead();
    const saving = move();
    renderer.suspend();
    renderer.dispose();
    expect(await saving).toMatchObject({ status: 'obsolete' });
    expect(write).not.toHaveBeenCalled();
    expect((await remount()).findOne('.topology-card')!.position()).toEqual(origin);
  });

  it('keeps ordinary standalone moves staged rather than waiting for a durable commit', async () => {
    const { card, destination, move, finishRead, write } = await mountBeforeRead(false);
    await finishRead();
    expect(await move()).toMatchObject({ status: 'staged' });
    expect(card.position()).toEqual(destination);
    expect(write).not.toHaveBeenCalled();
  });

  it('still lets a retained standalone view zoom before readback', async () => {
    const { stage, state, finishRead } = await mountBeforeRead(false);
    const before = stage.scaleX();
    click('zoom-in');
    expect(stage.scaleX()).toBeCloseTo(before * 1.15);
    await finishRead();
    expect(state.camera?.scale).toBe(stage.scaleX());
  });

  it('persists the settled standalone camera on hide and keeps later edits paused until BFCache restore', async () => {
    const [{ createRememberedLocalRenderer }, { RememberedViewState }, { RememberedScanEvidence },
      { createMemoryRememberedAdapter }, { RememberedMapStore }, { rememberedMapScope }] = await Promise.all([
      import('../src/experiments/konva-canvas/main'), import('../src/experiments/konva-canvas/remembered-view-state'),
      import('../src/experiments/konva-canvas/remembered-map-evidence'), import('../src/experiments/konva-canvas/remembered-map-adapter'),
      import('../src/experiments/konva-canvas/remembered-map-store'), import('../src/experiments/konva-canvas/remembered-map-model')
    ]);
    const state = new RememberedViewState();
    const adapter = createMemoryRememberedAdapter();
    const reader = new RememberedMapStore(rememberedMapScope(window.location.pathname), adapter);
    await state.read(new AbortController().signal, adapter);
    createRememberedLocalRenderer(startupShell(), state, new RememberedScanEvidence(), () => []);
    const camera = { cx: 23, cy: 41, scale: 0.8 };
    const later = { ...camera, cx: 81 };
    state.setCamera(camera, true);
    state.operatorSettled();
    expect((await reader.read()).revision).toBe(0);

    hide();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(state.canImport).toBe(false);
    state.setCamera(later, true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await reader.read()).toMatchObject({ revision: 1, layout: { camera } });

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(await reader.read()).toMatchObject({ revision: 2, layout: { camera: later } });
  });

  it('requests a standalone remembered flush before pause, once per BFCache suspension', async () => {
    const [{ createRememberedLocalRenderer }, { RememberedViewState }, { RememberedScanEvidence }] = await Promise.all([
      import('../src/experiments/konva-canvas/main'), import('../src/experiments/konva-canvas/remembered-view-state'),
      import('../src/experiments/konva-canvas/remembered-map-evidence')
    ]);
    const state = new RememberedViewState();
    const effects: string[] = [];
    vi.spyOn(state, 'flush').mockImplementation(() => { effects.push('flush requested'); });
    vi.spyOn(state, 'setFrozen').mockImplementation(frozen => { effects.push(frozen ? 'paused' : 'resumed'); });
    createRememberedLocalRenderer(startupShell(), state, new RememberedScanEvidence(), () => []);
    effects.length = 0;

    hide();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(effects).toEqual(['flush requested', 'paused']);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(effects).toEqual(['flush requested', 'paused', 'resumed']);
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    expect(effects).toEqual(['flush requested', 'paused', 'resumed', 'flush requested', 'paused']);
  });

  it('keeps the prior snapshot during a zero-size flush, then applies an early zoom and saves the first placements', async () => {
    const initial = { camera: { cx: 250, cy: 75, scale: 0.8 }, cards: [[idFor('First'), 40, 40, false]] as Layout['cards'] };
    writeLayout(initial);
    await mount(graphFor('First', 'Second'));
    click('zoom-in');
    hide();
    expect(layout()).toEqual({ version: 1, ...initial });
    resizeTo(900, 700);
    hide();
    expect(layout().camera).toMatchObject({ cx: 250, cy: 75 });
    expect(layout().camera.scale).toBeCloseTo(0.92);
    expect(layout().cards.map(([id]) => id)).toContain(idFor('Second'));
  });

  it('does not supersede a valid snapshot with an empty scene', async () => {
    const initial = { camera: { cx: 250, cy: 75, scale: 0.8 }, cards: [[idFor('First'), 40, 40, false]] as Layout['cards'] };
    writeLayout(initial);
    const { view } = await mount(graphFor());
    resizeTo(900, 700);
    view.progress(graphFor(), batch('complete', 'complete'));
    click('zoom-in');
    hide();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    expect(layout()).toEqual({ version: 1, ...initial });
  });

  it('retains pending live-only positions through incomplete and authoritative complete scans', async () => {
    const missing = idFor('Departed');
    const later = idFor('Later');
    writeLayout({ camera: { cx: 60, cy: 50, scale: 1 }, cards: [[missing, -500, -300, true], [later, 0, 0, true]] });
    const graph = graphFor('First');
    const { view, stage } = await mount(graph);
    resizeTo(900, 700);
    hide();
    const firstPos = stage.findOne(`#${idFor('First')}`)!.position();
    expect(firstPos).not.toEqual({ x: 0, y: 0 });
    expect(stage.findOne(`#${later}`)).toBeUndefined();
    view.progress(graph, batch('complete'));
    view.progress(graph, batch('limited', 'complete'));
    view.renderer.patch(addOwner('Later'));
    hide();
    expect(layout().cards).toContainEqual([missing, -500, -300, true]);
    expect(layout().cards).toContainEqual([later, 0, 0, true]);
    expect(stage.findOne(`#${later}`)!.position()).toEqual({ x: 0, y: 0 });
    expect(stage.findOne(`#${idFor('First')}`)!.position()).toEqual(firstPos);
    for (const incomplete of [buildLocalGraph({ locals: [{ name: 'ambiguous', readState: 'unread', readFailure: 'identity-unresolved' }] }),
      buildLocalGraph({ locals: [{ name: 'Owner', readState: 'read', actions: [{ alias: 'Call', node: 'Unassessed', endpoint: 'Go' }] }] })]) {
      view.progress(incomplete, batch('complete', 'complete'));
      click('zoom-in');
      hide();
      expect(layout().cards).toContainEqual([missing, -500, -300, true]);
    }
    view.progress(graphFor('First', 'Later'), batch('complete', 'complete'));
    click('zoom-in');
    hide();
    expect(layout().cards).toContainEqual([missing, -500, -300, true]);
    expect(layout().cards).toContainEqual([later, 0, 0, true]);
  });

  it('retains the live world centre across resize and BFCache and saves Reset at a supported scale', async () => {
    writeLayout({ camera: { cx: 80, cy: 35, scale: 0.8 }, cards: [[idFor('First'), -75_000, 0, true], [idFor('Second'), 75_000, 0, true]] });
    const { stage } = await mount(graphFor('First', 'Second'));
    resizeTo(1200, 800);
    click('zoom-in');
    const { x, y } = stage.position();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    const latest = layout().camera;
    // Mutate stored data while away; the retained stage must win on pageshow.
    writeLayout({ camera: { cx: -500, cy: 400, scale: 1 }, cards: [] });
    width = 800; height = 600;
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(stage.position()).toEqual({ x: x - 200, y: y - 100 });
    expect((400 - stage.x()) / stage.scaleX()).toBeCloseTo(latest.cx);
    expect((300 - stage.y()) / stage.scaleY()).toBeCloseTo(latest.cy);
    click('reset');
    hide();
    const fit = layout().camera;
    expect(fit.scale).toBe(stage.scaleX());
    expect(fit.scale).toBeLessThan(0.04);
    for (const xWorld of [-75_000, 75_000 + NODE_WIDTH]) {
      const screenX = stage.x() + xWorld * fit.scale;
      expect(screenX).toBeGreaterThanOrEqual(0);
      expect(screenX).toBeLessThanOrEqual(width);
      expect((xWorld - fit.cx) * fit.scale + width / 2).toBeCloseTo(screenX);
    }
    expect(layout().cards).toContainEqual([idFor('First'), -75_000, 0, true]);
    expect(layout().cards).toContainEqual([idFor('Second'), 75_000, 0, true]);
  });

  it('coalesces mount, repeated discovery inserts and camera gestures while the pass is active', async () => {
    const graph = graphFor('First');
    const { view } = await mount(graph);
    resizeTo(900, 700);
    const save = vi.spyOn(Storage.prototype, 'setItem');
    for (let index = 0; index < 6; index++) {
      vi.advanceTimersByTime(200);
      view.renderer.patch(addOwner(`New ${index}`));
      click('zoom-in');
    }
    expect(save).toHaveBeenCalledTimes(1);
    hide();
    expect(save).toHaveBeenCalledTimes(2);
    expect(layout().cards).toHaveLength(7);
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not enqueue writes during drag or pan frames even when discovery makes the session dirty', async () => {
    const graph = graphFor('First');
    const { stage, view } = await mount(graph);
    resizeTo(900, 700);
    hide();
    const before = layout();
    const card = stage.findOne(`#${idFor('First')}`)!;
    const cardStart = card.position();
    const stageStart = stage.position();
    const save = vi.spyOn(Storage.prototype, 'setItem');
    card.fire('dragstart', { target: card });
    card.position({ x: cardStart.x + 150, y: cardStart.y + 90 });
    card.fire('dragmove', { target: card });
    expect(save).not.toHaveBeenCalled();
    view.renderer.patch(addOwner('Late card'));
    vi.advanceTimersByTime(1500);
    expect(save).not.toHaveBeenCalled();
    expect(layout().camera).toEqual(before.camera);
    expect(layout().cards).toContainEqual([idFor('First'), cardStart.x, cardStart.y, false]);
    card.fire('dragend', { target: card });
    await vi.advanceTimersByTimeAsync(32); // allow the release-owned routing cut to settle before the next gesture
    stage.fire('dragstart', { target: stage });
    stage.position({ x: stageStart.x + 100, y: stageStart.y + 60 });
    stage.fire('dragmove', { target: stage });
    vi.advanceTimersByTime(1500);
    expect(save).not.toHaveBeenCalled();
    stage.fire('dragend', { target: stage });
    hide();
    expect(layout().camera).not.toEqual(before.camera);
    expect(layout().cards).toContainEqual([idFor('First'), cardStart.x + 150, cardStart.y + 90, true]);
  });

  it('emits one before/after record and replays it only in the matching settled scene', async () => {
    const { stage, view } = await mount(graphFor('First', 'Second'));
    const { observeCardMovement, canReplayCardMovement, replayCardMovement } = await import('../src/experiments/konva-canvas/main');
    resizeTo(900, 700);
    const card = stage.findOne(`#${idFor('First')}`)!;
    const start = card.position();
    const final = { x: start.x + 90, y: start.y + 40 };
    const complete = vi.fn<Parameters<typeof observeCardMovement>[0]>();
    const stop = observeCardMovement(complete);
    card.fire('dragstart', { target: card });
    card.position(final);
    card.fire('dragmove', { target: card });
    expect(complete).not.toHaveBeenCalled();
    card.fire('dragend', { target: card });
    await vi.advanceTimersByTimeAsync(32);
    expect(complete).toHaveBeenCalledTimes(1);
    const record = complete.mock.calls[0]![0];
    expect(record.before).toEqual([{ id: card.id(), ...start, pinned: false }]);
    expect(record.after).toEqual([{ id: card.id(), ...final, pinned: true }]);
    view.setFrozen(true);
    expect(replayCardMovement(record)).toBe(false);
    view.setFrozen(false);
    const zoom = stage.scaleX();
    expect(canReplayCardMovement(record)).toBe(true);
    expect(replayCardMovement(record)).toBe(true);
    expect(card.position()).toEqual(start);
    expect(stage.scaleX()).toBe(zoom);
    expect(replayCardMovement(record)).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);
    hide();
    expect(layout().cards).toContainEqual([card.id(), start.x, start.y, false]);
    stop();
  });

  it('rejects a completed move as soon as its actual shell generation changes', async () => {
    const { stage, advanceGeneration } = await mount(graphFor('First', 'Second'));
    const { observeCardMovement, canReplayCardMovement, replayCardMovement } = await import('../src/experiments/konva-canvas/main');
    resizeTo(900, 700);
    const card = stage.findOne(`#${idFor('First')}`)!;
    const final = { x: card.x() + 42, y: card.y() + 57 };
    const complete = vi.fn<Parameters<typeof observeCardMovement>[0]>();
    const stop = observeCardMovement(complete);
    card.fire('dragstart', { target: card });
    card.position(final);
    card.fire('dragend', { target: card });
    await vi.advanceTimersByTimeAsync(32);
    const record = complete.mock.calls[0]![0];
    expect(canReplayCardMovement(record)).toBe(true);
    advanceGeneration();
    expect(canReplayCardMovement(record)).toBe(false);
    expect(replayCardMovement(record)).toBe(false);
    expect(card.position()).toEqual(final);
    stop();
  });

  it('keeps the traced logical port across slot recycling and enrichment, then narrows to one wire', async () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Gate', readState: 'read' },
      { name: 'Frontend', readState: 'read', events: [
        { alias: 'Preset', node: 'Gate', endpoint: 'Gate1Output' },
        { alias: 'Switch', node: 'Gate', endpoint: 'Gate1Output' },
        ...Array.from({ length: 10 }, (_, index) => ({ alias: `Aux${index}`, node: 'Gate', endpoint: `Unused${index}` }))
      ] },
      { name: 'Later', readState: 'unread' }
    ] });
    window.history.replaceState(null, '', '/topology-canvas.html?source=local');
    const { stage, view } = await mount(graph);
    resizeTo(900, 540);
    const content = stage.getContent();
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
      const bounds = content.getBoundingClientRect();
      return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom ? content : null;
    } });
    stage.position({ x: 0, y: 0 }).scale({ x: 0.5, y: 0.5 });
    const gate = stage.findOne<Konva.Group>(`#${idFor('Gate')}`)!;
    gate.position({ x: 380, y: 200 });
    const status = () => document.querySelector('.canvas-failure')?.textContent;
    const ring = () => gate.find('Circle').find(shape => shape.getAttr('accessibleDescription') === 'Gate1Output')!;
    const slot = ring();
    const point = slot.getAbsolutePosition();
    const rect = gate.findOne<Konva.Rect>('Rect')!;
    // jsdom has no hit canvas raster. Keep the real Stage transform, DOM
    // listener order and Konva click handling, but supply known shape hits.
    const pageHit = gate.findOne<Konva.Group>('.overflow-rail-right')!.findOne('.overflow-page-hit')!;
    const pagePoint = pageHit.getAbsoluteTransform().point({ x: pageHit.width() / 2, y: pageHit.height() / 2 });
    const pageHits = gate.find('.overflow-page-hit') as unknown as Konva.Rect[];
    vi.spyOn(stage, 'getIntersection').mockImplementation(p => pageHits.find(hit => {
      if (!hit.isVisible()) return false;
      const center = hit.getAbsoluteTransform().point({ x: hit.width() / 2, y: hit.height() / 2 });
      return Math.abs(p.x - center.x) < hit.width() / 2 && Math.abs(p.y - center.y) < hit.height() / 2;
    }) ?? (p.x >= point.x - 4 ? rect : null));
    const pointer = (type: string, x = point.x + 2, y = point.y) => stage.container().dispatchEvent(Object.assign(
      new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }),
      { isPrimary: true, pointerId: 1, pointerType: 'touch' }
    ));
    const mouse = new MouseEvent('mouseup', { button: 0 });
    const beforeWires = stage.find('.topology-wire');
    const wireLayer = beforeWires[0]!.getLayer()!;
    const overlay = stage.findOne('.connection-selection-paint')!;
    const overlayLayer = overlay.getLayer()!;
    expect(overlay.isListening()).toBe(false);

    pointer('pointerdown');
    pointer('pointerup');
    rect.fire('tap', { evt: mouse }, true); // compatibility tap must not clear the trace
    expect(slot.getAttr('connectionSelected')).toBe(true);
    expect(status()).toContain('Gate1Output, 2 event connections selected.');
    expect(stage.find('.topology-wire')).toEqual(beforeWires);

    pointer('pointerdown', pagePoint.x, pagePoint.y);
    pointer('pointerup', pagePoint.x, pagePoint.y);
    expect(ring()).toBeUndefined();
    expect(slot.getAttr('connectionSelected')).toBe(false);
    const rail = gate.findOne<Konva.Group>('.overflow-rail-right-above')!;
    expect(rail.findOne('.overflow-takeoff-local')!.getAttr('connectionSelected')).toBe(true);
    expect(status()).toContain('2 event connections selected.');

    const owner = [...graph.nodes.values()].find(node => node.name === 'Later')!;
    view.renderer.patch({ ...batch('pending'), results: [{ owner, lookupState: 'found', source: 'local', issues: [], attempts: [],
      ...prepareRemoteOwnerInspection(owner, { events: { Later: { node: 'Gate', event: 'Gate1Output' } } }) }] });
    expect(status()).toContain('Gate1Output, 3 event connections selected.');
    expect(overlayLayer.getChildren().at(-1)).toBe(overlay);
    expect(overlayLayer.getZIndex()).toBeGreaterThanOrEqual(wireLayer.getZIndex());
    expect(overlayLayer.getZIndex()).toBeGreaterThan(gate.getLayer()!.getZIndex());
    expect(stage.find('.topology-wire').slice(0, beforeWires.length)).toEqual(beforeWires);

    const backPageHit = rail.findOne('.overflow-page-hit')!;
    const backPoint = backPageHit.getAbsoluteTransform().point({ x: backPageHit.width() / 2, y: backPageHit.height() / 2 });
    pointer('pointerdown', backPoint.x, backPoint.y);
    pointer('pointerup', backPoint.x, backPoint.y);
    expect(ring()).toBe(slot);
    expect(slot.getAttr('connectionSelected')).toBe(true);
    const switchWire = projectLocalGraph(graph).edges.find(edge => edge.bindingAlias === 'Switch')!;
    pointer('pointerdown', 0, 0); // settle the previous simulated control gesture on blank canvas
    pointer('pointerup', 0, 0);
    wireLayer.findOne(`#${switchWire.id}`)!.fire('click', { evt: mouse }, true);
    expect(status()).toContain('Event delivery selected: Gate, Gate1Output to Frontend, Switch via Switch.');
    expect(stage.find('Circle').filter(shape => shape.getAttr('connectionSelected'))).toHaveLength(2);
    expect(slot.getAttr('connectionSelected')).toBe(true);

    stage.container().focus();
    expect(document.activeElement).toBe(stage.container());
    const key = (key: string) => stage.container().dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true }));
    document.querySelector<HTMLDialogElement>('dialog[open]')?.close(); // jsdom does not implement native Escape dismissal
    key('Escape');
    expect(status()).toBe('Connection selection cleared.');
    pointer('pointerdown');
    pointer('pointercancel');
    pointer('pointerup');
    expect(stage.find('Circle').filter(shape => shape.getAttr('connectionSelected'))).toHaveLength(0);

    pointer('pointerdown', 0, 0);
    pointer('pointercancel');
    stage.container().focus();
    for (let i = 0; i < 3 && !stage.container().getAttribute('aria-label')?.startsWith('Gate.'); i++) key('ArrowRight');
    key(']');
    expect(stage.container().getAttribute('aria-label')).toContain('Port: Gate1Output. Space traces this port.');
    expect(key(' ')).toBe(false);
    expect(status()).toContain('Gate1Output, 3 event connections selected.');
  });

  it('uses individual curved wires below cards and a non-interactive foreground trace by default', async () => {
    const { stage } = await mount(buildLocalGraph({ locals: [
      { name: 'Gate', readState: 'read' },
      { name: 'Frontend', readState: 'read', events: [{ alias: 'Switch', node: 'Gate', endpoint: 'Gate1Output' }] }
    ] }));
    resizeTo(900, 540);
    const { wireRoutingStatus } = await import('../src/experiments/konva-canvas/main');
    expect(wireRoutingStatus()).toMatchObject({ mounted: 1, pending: 0, style: 'curved' });
    const wire = stage.findOne('.topology-wire')!.getLayer()!;
    const cards = stage.findOne('.topology-card')!.getLayer()!;
    const trace = stage.findOne('.connection-selection-paint')!.getLayer()!;
    expect(wire.listening()).toBe(true);
    expect(trace.listening()).toBe(false);
    expect(wire.zIndex()).toBeLessThan(cards.zIndex());
    expect(trace.zIndex()).toBeGreaterThan(cards.zIndex());
  });
});

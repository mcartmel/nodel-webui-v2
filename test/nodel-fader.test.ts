import { flush } from './helpers';

const actionMock = vi.hoisted(() => ({
  callNodeAction: vi.fn()
}));

const activityMock = vi.hoisted(() => ({
  listeners: [] as Array<(state: any) => void>,
  dispose: vi.fn()
}));

vi.mock('../src/api/nodel-host-client', () => ({
  callNodeAction: (name: string, payload: unknown) => actionMock.callNodeAction(name, payload)
}));

vi.mock('../src/data/node-activity-source', () => ({
  subscribeNodeActivity: vi.fn((_element: HTMLElement, listener: (state: any) => void) => {
    activityMock.listeners.push(listener);
    return { dispose: activityMock.dispose };
  })
}));

import '../src/components/nodel-button';
import '../src/components/nodel-fader';
import '../src/components/nodel-meter';
import '../src/components/nodel-status-indicator';

function emitSignal(alias: string, arg: unknown) {
  for (const listener of activityMock.listeners) {
    listener({
      loading: false,
      connected: true,
      error: '',
      batch: {
        items: [{ entry: { seq: 1, timestamp: '2026-06-14T00:00:00Z', source: 'local', type: 'event', alias, arg }, changed: true, live: true }],
        replace: false,
        transport: 'websocket',
        nextSeq: 2
      }
    });
  }
}

function pointerEvent(type: string, props: Record<string, unknown> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

describe('nodel-fader', () => {
  beforeEach(() => {
    vi.useRealTimers();
    actionMock.callNodeAction.mockReset();
    actionMock.callNodeAction.mockResolvedValue({});
    activityMock.listeners = [];
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" nudge="5"></nodel-fader>';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders a vertical slider with readout and nudge buttons', async () => {
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    expect(fader.dataset.orientation).toBe('vertical');
    expect(fader.dataset.compoundAlign).toBe('end');
    expect(fader.dataset.variant).toBe('default');
    expect(fader.dataset.tone).toBe('solid');
    expect(fader.style.getPropertyValue('--nodel-fader-value')).toBe('0.5');
    expect(track.getAttribute('role')).toBe('slider');
    expect(track.getAttribute('aria-valuenow')).toBe('50');
    const readout = fader.querySelector('.nodel-fader-readout') as HTMLElement;
    expect(readout.textContent).toBe('50%');
    expect(readout.parentElement).toBe(track);
    expect(fader.dataset.readoutPosition).toBe('bottom');
    fader.setAttribute('value', '25');
    expect(fader.dataset.readoutPosition).toBe('top');
    expect((fader.querySelector('.nodel-fader-nudge-down') as HTMLButtonElement).hidden).toBe(false);
  });

  it('moves only the readout when changing destinations and preserves focus and accessible value', async () => {
    document.body.innerHTML = '<nodel-fader label="Program" value="50" nudge="5" actions="Preview:live; SetVolume:commit"><nodel-meter></nodel-meter></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();
    const fader = document.querySelector<HTMLElement>('nodel-fader')!;
    const control = fader.querySelector<HTMLElement>('.nodel-fader-control')!;
    const track = fader.querySelector<HTMLElement>('.nodel-fader-track')!;
    const readout = fader.querySelector<HTMLElement>('.nodel-fader-readout')!;
    const meter = fader.querySelector<HTMLElement>('nodel-meter')!;
    const change = vi.fn();
    fader.addEventListener('nodel-fader-change', change);
    track.focus();

    const observer = new MutationObserver(() => {});
    observer.observe(fader, { childList: true, subtree: true });
    const movedElements = () => observer.takeRecords().flatMap(({ addedNodes, removedNodes }) =>
      [...addedNodes, ...removedNodes].filter((node) => node instanceof HTMLElement));

    expect(fader.dataset.visual).toBe('default');
    expect(fader.dataset.readoutPosition).toBe('bottom');
    expect(readout.parentElement).toBe(track);
    fader.setAttribute('value', '25');
    expect(fader.dataset.readoutPosition).toBe('top');
    expect(movedElements()).toEqual([]);

    fader.setAttribute('readout-position', 'auto');
    fader.setAttribute('visual', 'mixer');
    expect(fader.dataset.visual).toBe('mixer');
    expect(fader.dataset.readoutPosition).toBe('below');
    expect(readout.parentElement).toBe(control);
    expect(readout.previousElementSibling).toBe(control.querySelector('.nodel-fader-nudge-up'));
    expect(movedElements()).toEqual([readout, readout]);

    fader.setAttribute('readout-position', 'below');
    fader.setAttribute('visual', 'invalid');
    fader.setAttribute('value', '75');
    expect(fader.dataset.visual).toBe('default');
    expect(fader.dataset.readoutPosition).toBe('below');
    expect(readout.parentElement).toBe(control);
    fader.setAttribute('readout', 'hide');
    expect(readout.hidden).toBe(true);
    expect(readout.getAttribute('aria-hidden')).toBe('true');
    expect(track.getAttribute('role')).toBe('slider');
    expect(track.getAttribute('aria-label')).toBe('Program');
    expect(track.getAttribute('aria-valuemin')).toBe('0');
    expect(track.getAttribute('aria-valuemax')).toBe('100');
    expect(track.getAttribute('aria-valuenow')).toBe('75');
    expect(track.getAttribute('aria-valuetext')).toBe('75%');
    expect(document.activeElement).toBe(track);
    fader.setAttribute('readout', 'show');
    expect(readout.hidden).toBe(false);
    expect(readout.getAttribute('aria-hidden')).toBe('true');
    expect(readout.textContent).toBe('75%');
    expect(track.getAttribute('aria-valuenow')).toBe('75');
    expect(track.getAttribute('aria-valuetext')).toBe('75%');
    expect(movedElements()).toEqual([]);

    fader.setAttribute('readout-position', 'invalid');
    expect(fader.dataset.readoutPosition).toBe('bottom');
    expect(readout.parentElement).toBe(track);
    expect(movedElements()).toEqual([readout, readout]);

    fader.setAttribute('orientation', 'horizontal');
    fader.setAttribute('value', '49');
    expect(fader.dataset.readoutPosition).toBe('right');
    expect(movedElements()).toEqual([]);
    fader.setAttribute('value', '50');
    expect(fader.dataset.readoutPosition).toBe('left');
    expect(readout.parentElement).toBe(track);
    expect(movedElements()).toEqual([]);

    observer.disconnect();
    expect(fader.querySelector('.nodel-fader-track')).toBe(track);
    expect(fader.querySelector('.nodel-fader-readout')).toBe(readout);
    expect(fader.querySelector('nodel-meter')).toBe(meter);
    expect(fader.querySelector('.nodel-fader-rail')?.contains(meter)).toBe(true);
    expect(document.activeElement).toBe(track);
    await flush();
    expect(actionMock.callNodeAction).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it('supports configurable compound rail alignment', async () => {
    document.body.innerHTML = '<nodel-fader compound-align="top"><nodel-meter></nodel-meter></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    expect(fader.dataset.compoundAlign).toBe('start');

    fader.setAttribute('compound-align', 'center');
    expect(fader.dataset.compoundAlign).toBe('center');

    fader.setAttribute('compound-align', 'bottom');
    expect(fader.dataset.compoundAlign).toBe('end');
  });

  it('supports semantic variants and surface tones', async () => {
    document.body.innerHTML = '<nodel-fader variant="warning" tone="soft" value="40"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    expect(fader.dataset.variant).toBe('warning');
    expect(fader.dataset.tone).toBe('soft');

    fader.setAttribute('variant', 'bad');
    fader.setAttribute('tone', 'bad');
    expect(fader.dataset.variant).toBe('default');
    expect(fader.dataset.tone).toBe('solid');
  });

  it('preserves compound child nodes inside the rail', async () => {
    document.body.innerHTML = `
      <nodel-fader label="Zone" value="60">
        <nodel-meter value="70"></nodel-meter>
        <nodel-status-indicator value="present"></nodel-status-indicator>
        <nodel-button>Mute</nodel-button>
      </nodel-fader>
    `;
    await customElements.whenDefined('nodel-fader');
    await customElements.whenDefined('nodel-meter');
    await customElements.whenDefined('nodel-button');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const meter = fader.querySelector('nodel-meter') as HTMLElement;
    const button = fader.querySelector('nodel-button') as HTMLElement;
    fader.setAttribute('value', '65');

    expect(fader.querySelector('.nodel-fader-rail')?.contains(meter)).toBe(true);
    expect(fader.querySelector('.nodel-fader-rail')?.contains(button)).toBe(true);
    expect(fader.querySelector('nodel-meter')).toBe(meter);
    expect(fader.querySelector('nodel-button')).toBe(button);
  });

  it('supports keyboard commits through bound actions', async () => {
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" step="5" action="SetVolume"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await flush();

    expect(fader.getAttribute('value')).toBe('55');
    expect(actionMock.callNodeAction).toHaveBeenCalledTimes(1);
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetVolume', { arg: 55 });
  });

  it('uses join as action and value signal shorthand', async () => {
    document.body.innerHTML = '<nodel-fader join="Volume" value="50" step="5"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    emitSignal('Volume', 30);
    expect(fader.getAttribute('value')).toBe('30');

    track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await flush();
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('Volume', { arg: 35 });
  });

  it('supports live and commit action phases', async () => {
    document.body.innerHTML = '<nodel-fader value="50" actions="Preview:live; SetVolume:commit"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenCalledTimes(1);
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetVolume', { arg: 51 });
  });

  it('runs explicit live before final commit during drags', async () => {
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" actions="Preview:live; SetVolume:commit"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.setPointerCapture = vi.fn();
    track.releasePointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 40, height: 100, top: 0, right: 40, bottom: 100, left: 0, toJSON: () => ({}) });

    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientY: 20 }));
    document.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientY: 10 }));
    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, clientY: 10 }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenNthCalledWith(1, 'Preview', { arg: 67 });
    expect(actionMock.callNodeAction).toHaveBeenNthCalledWith(2, 'SetVolume', { arg: 67 });
  });

  it('recreates the live throttle when the interval changes', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" actions="Preview:live" live-interval="200"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.setPointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 40, height: 100, top: 0, right: 40, bottom: 100, left: 0, toJSON: () => ({}) });

    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientY: 20 }));
    document.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientY: 10 }));
    await Promise.resolve();
    expect(actionMock.callNodeAction).toHaveBeenCalledTimes(1);

    fader.setAttribute('live-interval', '50');
    document.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientY: 0 }));
    await Promise.resolve();
    expect(actionMock.callNodeAction).toHaveBeenCalledTimes(2);
  });

  it('does not dispatch change events when action calls fail', async () => {
    actionMock.callNodeAction.mockRejectedValue(new Error('No route'));
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" step="5" action="Missing"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    const change = vi.fn();
    fader.addEventListener('nodel-fader-change', change);
    track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await flush();

    expect(change).not.toHaveBeenCalled();
  });

  it('updates value, label, and disabled state from signals', async () => {
    document.body.innerHTML = '<nodel-fader signal="Volume" signals="Name:label; Lock:disabled"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    emitSignal('Volume', 35);
    emitSignal('Name', 'Program');
    emitSignal('Lock', true);

    expect(fader.getAttribute('value')).toBe('35');
    expect(fader.getAttribute('label')).toBe('Program');
    expect(fader.hasAttribute('disabled')).toBe(true);
  });

  it('does not jump on pointer down and commits after relative drag', async () => {
    document.body.innerHTML = '<nodel-fader label="Volume" value="50" action="SetVolume"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.setPointerCapture = vi.fn();
    track.releasePointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 40, height: 100, top: 0, right: 40, bottom: 100, left: 0, toJSON: () => ({}) });

    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientY: 20 }));
    expect(fader.getAttribute('value')).toBe('50');

    document.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientY: 10 }));
    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, clientY: 10 }));
    await flush();

    expect(fader.getAttribute('value')).toBe('67');
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetVolume', { arg: 67 });
  });

  it.each([
    { orientation: 'vertical', width: 44, height: 100, start: { clientY: 20 }, end: { clientY: 6 } },
    { orientation: 'horizontal', width: 100, height: 44, start: { clientX: 20 }, end: { clientX: 34 } }
  ])('drags the $orientation mixer cap relatively and commits using its travel', async ({ orientation, width, height, start, end }) => {
    document.body.innerHTML = `<nodel-fader visual="mixer" orientation="${orientation}" value="50" action="SetVolume"></nodel-fader>`;
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector<HTMLElement>('nodel-fader')!;
    const track = fader.querySelector<HTMLElement>('.nodel-fader-track')!;
    const cap = fader.querySelector<HTMLElement>('.nodel-fader-thumb')!;
    track.setPointerCapture = vi.fn();
    track.releasePointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width, height, top: 0, right: width, bottom: height, left: 0, toJSON: () => ({}) });
    // Unit 4 will set these CSS values; usable travel is 100 - 26 - 2 * 2 = 70px.
    track.style.setProperty('--nodel-fader-thumb-size', '26px');
    track.style.setProperty('--nodel-fader-thumb-inset', '2px');
    expect(fader.dataset.readoutPosition).toBe('below');

    cap.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, ...start }));
    expect(track.setPointerCapture).toHaveBeenCalledWith(1);
    expect(fader.getAttribute('value')).toBe('50');

    document.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, ...end }));
    expect(fader.getAttribute('value')).toBe('70');
    expect(actionMock.callNodeAction).not.toHaveBeenCalled();

    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, ...end }));
    await flush();
    expect(track.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(actionMock.callNodeAction).toHaveBeenCalledExactlyOnceWith('SetVolume', { arg: 70 });
  });

  it.each([
    { orientation: 'vertical', value: '', unit: 'db', step: '1', expected: -60 },
    { orientation: 'horizontal', value: '', unit: 'db', step: '1', expected: -60 },
    { orientation: 'vertical', value: '150', unit: 'percent', step: '1', expected: 100 },
    { orientation: 'horizontal', value: '150', unit: 'percent', step: '1', expected: 100 },
    { orientation: 'vertical', value: '-12.4', unit: 'db', step: '1', expected: -12 },
    { orientation: 'horizontal', value: '-12.4', unit: 'db', step: '1', expected: -12 }
  ])('commits the displayed normalized value on stationary $orientation release ($unit, value="$value")', async ({ orientation, value, unit, step, expected }) => {
    const valueAttribute = value === '' ? '' : ` value="${value}"`;
    document.body.innerHTML = `<nodel-fader visual="mixer" orientation="${orientation}" unit="${unit}" step="${step}"${valueAttribute} actions="Preview:live; SetVolume:commit"></nodel-fader>`;
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();

    const fader = document.querySelector<HTMLElement>('nodel-fader')!;
    const track = fader.querySelector<HTMLElement>('.nodel-fader-track')!;
    track.setPointerCapture = vi.fn();
    track.releasePointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 100, height: 100, top: 0, right: 100, bottom: 100, left: 0, toJSON: () => ({}) });
    const change = vi.fn();
    fader.addEventListener('nodel-fader-change', change);

    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientX: 25, clientY: 25 }));
    expect(track.getAttribute('aria-valuenow')).toBe(String(expected));
    expect(fader.getAttribute('value')).toBe(value || null);
    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, clientX: 25, clientY: 25 }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenCalledExactlyOnceWith('SetVolume', { arg: expected });
    expect(change).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: expect.objectContaining({ value: expected, phase: 'commit', committed: true, live: false })
    }));
  });

  it('cleans up a drag on disconnect without committing it', async () => {
    document.body.innerHTML = '<nodel-fader value="50" action="SetVolume"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await flush();

    const fader = document.querySelector('nodel-fader') as HTMLElement;
    const track = fader.querySelector('.nodel-fader-track') as HTMLElement;
    track.setPointerCapture = vi.fn();
    track.releasePointerCapture = vi.fn();
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 40, height: 100, top: 0, right: 40, bottom: 100, left: 0, toJSON: () => ({}) });

    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientY: 20 }));
    expect(fader.dataset.dragging).toBe('true');
    fader.remove();
    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    await flush();

    expect(track.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(fader.dataset.dragging).toBeUndefined();
    expect(actionMock.callNodeAction).not.toHaveBeenCalled();

    document.body.append(fader);
    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientY: 20 }));
    expect(fader.dataset.dragging).toBe('true');
  });

  it('does not call actions from a detached fader or a stale nudge release', async () => {
    document.body.innerHTML = '<nodel-fader value="50" nudge="5" actions="Preview:live; Commit:commit"></nodel-fader>';
    await customElements.whenDefined('nodel-fader');
    await Promise.resolve();
    const fader = document.querySelector<HTMLElement>('nodel-fader')!;
    const increase = fader.querySelector<HTMLElement>('.nodel-fader-nudge-up')!;

    increase.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1 }));
    await flush();
    actionMock.callNodeAction.mockClear();
    fader.remove();
    document.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
    fader.querySelector<HTMLElement>('.nodel-fader-track')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await flush();

    expect(actionMock.callNodeAction).not.toHaveBeenCalled();
  });
});

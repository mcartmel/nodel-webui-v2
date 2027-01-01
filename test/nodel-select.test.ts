import { installControlRuntime } from '../src/data/control-runtime';
import { flush } from './helpers';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected test fixture value');
  return value;
}

const actionMock = vi.hoisted(() => ({ callNodeAction: vi.fn() }));
const activityMock = vi.hoisted(() => ({ listeners: [] as Array<(state: any) => void>, dispose: vi.fn() }));

vi.mock('../src/api/nodel-host-client', () => ({ callNodeAction: (name: string, payload: unknown) => actionMock.callNodeAction(name, payload) }));
vi.mock('../src/data/node-activity-source', () => ({
  subscribeNodeActivity: vi.fn((_element: HTMLElement, listener: (state: any) => void) => {
    activityMock.listeners.push(listener);
    return { dispose: activityMock.dispose };
  })
}));

import '../src/components/nodel-select';

function emitSignal(alias: string, arg: unknown) {
  for (const listener of activityMock.listeners) {
    listener({ loading: false, connected: true, error: '', batch: { items: [{ entry: { seq: 1, timestamp: '2026-06-18T00:00:00Z', source: 'local', type: 'event', alias, arg }, changed: true, live: true }], replace: false, transport: 'websocket', nextSeq: 2 } });
  }
}

function emitActivityState(state: any) {
  for (const listener of activityMock.listeners) {
    listener(state);
  }
}

describe('nodel-select', () => {
  beforeEach(() => {
    actionMock.callNodeAction.mockReset();
    actionMock.callNodeAction.mockResolvedValue({});
    activityMock.listeners = [];
    document.body.innerHTML = '';
  });

  it('renders a trigger and preserves button options in the panel', async () => {
    document.body.innerHTML = `
      <nodel-select label="Source" value="HDMI 2" variant="primary" tone="soft">
        <nodel-button value="HDMI 1">HDMI 1</nodel-button>
        <nodel-button value="HDMI 2">HDMI 2</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await customElements.whenDefined('nodel-button');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    expect(select.dataset.variant).toBe('primary');
    expect(select.querySelector('.nodel-select-value')?.textContent).toBe('HDMI 2');
    expect(select.querySelector('.nodel-select-panel')?.querySelectorAll('nodel-button')).toHaveLength(2);
    expect(required(document.querySelectorAll('nodel-button')[1]).hasAttribute('active')).toBe(true);
    const selectedButton = required(document.querySelectorAll('nodel-button button')[1]);
    expect(selectedButton.getAttribute('role')).toBe('option');
    expect(selectedButton.getAttribute('aria-selected')).toBe('true');
    expect(selectedButton.hasAttribute('aria-pressed')).toBe(false);
    const options = Array.from(select.querySelectorAll<HTMLElement>('nodel-button'));
    expect(required(options[1]).getAttribute('variant')).toBe('primary');
    expect(required(options[1]).getAttribute('tone')).toBe('soft');

    select.setAttribute('value', 'HDMI 1');
    expect(required(options[0]).hasAttribute('active')).toBe(true);
    expect(required(options[0]).getAttribute('variant')).toBe('primary');
    expect(required(options[0]).getAttribute('tone')).toBe('soft');
    expect(required(options[1]).hasAttribute('active')).toBe(false);
    expect(required(options[1]).hasAttribute('variant')).toBe(false);
    expect(required(options[1]).hasAttribute('tone')).toBe(false);
  });

  it('preserves explicitly authored option appearance after selection moves', async () => {
    document.body.innerHTML = `
      <nodel-select value="A" variant="primary" tone="soft">
        <nodel-button value="A" variant="danger" tone="outline">A</nodel-button>
        <nodel-button value="B">B</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const options = Array.from(select.querySelectorAll<HTMLElement>('nodel-button'));
    select.setAttribute('value', 'B');

    expect(required(options[0]).hasAttribute('active')).toBe(false);
    expect(required(options[0]).getAttribute('variant')).toBe('danger');
    expect(required(options[0]).getAttribute('tone')).toBe('outline');
    expect(required(options[1]).getAttribute('variant')).toBe('primary');
    expect(required(options[1]).getAttribute('tone')).toBe('soft');
  });

  it('makes the first native select option tabbable when opened without a selected value', async () => {
    document.body.innerHTML = `
      <nodel-select open>
        <nodel-button value="A">A</nodel-button>
        <nodel-button value="B">B</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await customElements.whenDefined('nodel-button');
    await flush();

    const buttons = Array.from(document.querySelectorAll('nodel-button button'));
    expect(buttons.map((button) => button.getAttribute('tabindex'))).toEqual(['0', '-1']);
  });

  it('honours explicit top and bottom placements', async () => {
    document.body.innerHTML = '<nodel-select placement="top" open><nodel-button>A</nodel-button></nodel-select>';
    await flush();
    const select = document.querySelector('nodel-select') as HTMLElement;
    expect(select.dataset.placement).toBe('top');
    select.setAttribute('placement', 'bottom');
    expect(select.dataset.placement).toBe('bottom');
  });

  it('auto-places against the visual viewport and repositions while open', async () => {
    const originalVisualViewport = window.visualViewport;
    let triggerTop = 430;
    const viewportListeners = new Map<string, EventListener>();
    const visualViewport = {
      height: 500,
      offsetTop: 0,
      addEventListener: vi.fn((name: string, listener: EventListener) => viewportListeners.set(name, listener)),
      removeEventListener: vi.fn((name: string) => viewportListeners.delete(name))
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    document.body.innerHTML = '<nodel-select placement="auto"><nodel-button>A</nodel-button><nodel-button>B</nodel-button></nodel-select>';
    await flush();
    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    const panel = select.querySelector('.nodel-select-panel') as HTMLElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockImplementation(() => ({ top: triggerTop, bottom: triggerTop + 50, left: 0, right: 200, width: 200, height: 50, x: 0, y: triggerTop, toJSON: () => ({}) }));
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 180 });

    trigger.click();
    expect(select.dataset.placement).toBe('top');
    triggerTop = 20;
    window.dispatchEvent(new Event('resize'));
    expect(select.dataset.placement).toBe('bottom');

    select.removeAttribute('open');
    expect(visualViewport.removeEventListener).toHaveBeenCalled();
    select.remove();
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport });
  });

  it('repositions auto placement when the open panel changes size', async () => {
    const resizeCallback: { value: ResizeObserverCallback | null } = { value: null };
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback.value = callback;
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    });
    let panelHeight = 80;
    document.body.innerHTML = '<nodel-select placement="auto"><nodel-button>A</nodel-button></nodel-select>';
    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    const panel = select.querySelector('.nodel-select-panel') as HTMLElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ top: 500, bottom: 550, left: 0, right: 200, width: 200, height: 50, x: 0, y: 500, toJSON: () => ({}) });
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, get: () => panelHeight });

    trigger.click();
    expect(select.dataset.placement).toBe('bottom');
    panelHeight = 400;
    resizeCallback.value?.([], {} as ResizeObserver);
    expect(select.dataset.placement).toBe('top');
    select.removeAttribute('open');
    expect(disconnect).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('opens, selects an option, and calls an action', async () => {
    document.body.innerHTML = `
      <nodel-select action="SetSource" arg-type="string">
        <nodel-button value="HDMI 1">HDMI 1</nodel-button>
        <nodel-button value="HDMI 2">HDMI 2</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    select.querySelector('.nodel-select-trigger')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(select.hasAttribute('open')).toBe(true);
    required(document.querySelectorAll('nodel-button button')[1]).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetSource', { arg: 'HDMI 2' });
    expect(select.getAttribute('value')).toBe('HDMI 2');
    expect(select.hasAttribute('open')).toBe(false);
  });

  it('rejects invalid select JSON args before calling actions', async () => {
    document.body.innerHTML = '<nodel-select action="SetPayload" arg-type="json"><nodel-button value="{">Bad</nodel-button></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const error = vi.fn();
    select.addEventListener('nodel-select-error', error);
    document.querySelector('nodel-button button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();

    expect(actionMock.callNodeAction).not.toHaveBeenCalled();
    expect(select.getAttribute('value')).toBeNull();
    expect(required(error.mock.calls[0])[0].detail.error).toBe('Invalid JSON argument');
  });

  it('ignores stale failed selections after a newer select succeeds', async () => {
    let rejectFirst: (error: Error) => void = () => undefined;
    actionMock.callNodeAction
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => {
        rejectFirst = reject;
      }))
      .mockResolvedValueOnce({});
    document.body.innerHTML = `
      <nodel-select action="SetSource">
        <nodel-button value="A">A</nodel-button>
        <nodel-button value="B">B</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const error = vi.fn();
    select.addEventListener('nodel-select-error', error);
    required(document.querySelectorAll('nodel-button button')[0]).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    required(document.querySelectorAll('nodel-button button')[1]).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();

    expect(select.getAttribute('value')).toBe('B');
    rejectFirst(new Error('No route'));
    await flush();
    expect(select.getAttribute('value')).toBe('B');
    expect(error).not.toHaveBeenCalled();
  });

  it('uses join as action and value signal shorthand', async () => {
    document.body.innerHTML = '<nodel-select join="Source"><nodel-button value="A">A</nodel-button></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    document.querySelector('nodel-button button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('Source', { arg: 'A' });

    emitSignal('Source', 'B');
    expect(select.getAttribute('value')).toBe('B');
  });

  it('updates label and disabled from signals', async () => {
    document.body.innerHTML = '<nodel-select signals="Name:label; Lock:disabled"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Name', 'Input');
    emitSignal('Lock', true);
    expect(select.getAttribute('label')).toBe('Input');
    expect(select.hasAttribute('disabled')).toBe(true);
  });

  it('renders dynamic options from raw signal payloads and calls the shared action', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources" action="SetSource">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    expect(select.dataset.optionsState).toBe('loading');
    expect(select.querySelectorAll('nodel-button')).toHaveLength(1);

    emitSignal('Sources', [{ key: 'hdmi1', value: 'HDMI 1' }, { value: 'hdmi2', label: 'HDMI 2' }]);
    await flush();

    const options = Array.from(select.querySelectorAll('nodel-button')) as HTMLElement[];
    expect(select.dataset.optionsState).toBe('ready');
    expect(options.map((option) => `${option.getAttribute('value')}:${option.textContent}`)).toEqual(['hdmi1:HDMI 1', 'hdmi2:HDMI 2']);

    required(options[1]).querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetSource', { arg: 'hdmi2' });
    expect(select.getAttribute('value')).toBe('hdmi2');
  });

  it('applies spaced options-signal bindings to compact wire aliases', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Available Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();
    const select = document.querySelector('nodel-select') as HTMLElement;
    const updated = vi.fn();
    select.addEventListener('nodel-options-updated', updated);

    emitSignal('AvailableSources', [{ value: 'A', label: 'Alpha' }]);
    await flush();

    expect(select.dataset.optionsState).toBe('ready');
    expect(Array.from(select.querySelectorAll('nodel-button'), (option) => option.textContent)).toEqual(['Alpha']);
    expect(updated).toHaveBeenCalledOnce();
  });

  it.for([
    'Sources.items:options; Sources.name:label',
    'Sources.lock:disabled(any); Sources.items:options'
  ])('stops replay after an options listener disconnects: %s', (bindings, { onTestFinished }) => {
    const dispose = vi.fn();
    onTestFinished(installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, listener) => {
        listener({ loading: false, connected: true, error: '', entries: [
          { seq: 1, timestamp: '', source: 'local', type: 'event', alias: 'Sources', arg: { lock: true, items: ['A'], name: 'Stale' } }
        ] });
        return { dispose };
      }
    }));
    const select = document.createElement('nodel-select');
    document.body.append(select);
    select.addEventListener('nodel-options-updated', () => select.remove());
    select.setAttribute('signals', bindings);

    expect(select.isConnected).toBe(false);
    expect(select.hasAttribute('label')).toBe(false);
    expect(select.hasAttribute('disabled')).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it.each([
    ['signal', 'AvailableSources:options'],
    ['signals', 'Other:options; AvailableSources:options']
  ])('keeps %s options when a redundant options-signal is removed, then resets on real changes', (attribute, bindings) => {
    document.body.innerHTML = `
      <nodel-select ${attribute}="${bindings}" options-signal="Available Sources">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    const select = document.querySelector<HTMLElement>('nodel-select')!;
    emitSignal('AvailableSources', ['A']);
    const option = select.querySelector('nodel-button');
    expect(option?.textContent).toBe('A');

    select.removeAttribute('options-signal');
    expect(select.dataset.optionsState).toBe('ready');
    expect(select.querySelector('nodel-button')).toBe(option);
    expect(activityMock.listeners).toHaveLength(1);

    select.setAttribute(attribute, 'Other Sources:options');
    expect(select.dataset.optionsState).toBe('loading');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');
    emitSignal('OtherSources', ['B']);
    expect(select.dataset.optionsState).toBe('ready');
    expect(select.querySelector('nodel-button')?.textContent).toBe('B');

    select.removeAttribute(attribute);
    expect(select.dataset.optionsState).toBe('static');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');
  });

  it('keeps the last valid dynamic select options on malformed payloads', async () => {
    document.body.innerHTML = '<nodel-select signals="Sources:options"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const error = vi.fn();
    select.addEventListener('nodel-options-error', error);
    emitSignal('Sources', ['A', 'B']);
    emitSignal('Sources', ['A', 'A']);
    await flush();

    expect(select.dataset.optionsState).toBe('error');
    expect(error).toHaveBeenCalledTimes(1);
    expect(Array.from(select.querySelectorAll('nodel-button')).map((option) => option.textContent)).toEqual(['A', 'B']);
  });

  it('reports an invalid first dynamic select payload and recovers', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A', 'A']);
    await flush();
    expect(select.dataset.optionsState).toBe('error');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');

    emitSignal('Sources', ['A']);
    await flush();
    expect(select.dataset.optionsState).toBe('ready');
    expect(select.querySelector('nodel-button')?.textContent).toBe('A');
  });

  it('restores authored select fallback when the options binding is removed', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources" value="Fallback">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    expect(select.querySelector('nodel-button')?.textContent).toBe('A');

    select.removeAttribute('options-signal');
    await flush();

    expect(select.dataset.optionsState).toBe('static');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');
    expect(select.querySelector('nodel-button')?.hasAttribute('active')).toBe(true);
    expect(select.querySelector('nodel-button button')?.getAttribute('role')).toBe('option');
    expect(select.querySelector('nodel-button button')?.getAttribute('aria-selected')).toBe('true');
  });

  it('updates dynamic select labels without replacing the generated button shell', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await customElements.whenDefined('nodel-button');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', [{ value: 'A', label: 'A' }]);
    await flush();
    const option = select.querySelector('nodel-button') as HTMLElement;
    const button = option.querySelector('button');

    emitSignal('Sources', [{ value: 'A', label: 'Alpha' }]);
    await flush();

    expect(option.querySelector('button')).toBe(button);
    expect(option.textContent).toBe('Alpha');
  });

  it('returns focus to the trigger when focused fallback is replaced by dynamic options', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources" open>
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await customElements.whenDefined('nodel-button');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    const fallbackButton = select.querySelector('nodel-button button') as HTMLButtonElement;
    fallbackButton.focus();
    expect(document.activeElement).toBe(fallbackButton);

    emitSignal('Sources', ['A']);
    await flush();

    expect(document.activeElement).toBe(trigger);
    expect(select.hasAttribute('open')).toBe(false);
  });

  it('does not treat options aggregation bindings as active dynamic options', async () => {
    document.body.innerHTML = `
      <nodel-select signals="Sources:options(all)">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    expect(select.dataset.optionsState).toBe('static');
    expect(activityMock.listeners).toHaveLength(0);
  });

  it('restores retained dynamic select state after transport recovery', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    await flush();
    expect(select.dataset.optionsState).toBe('ready');

    emitActivityState({ loading: false, connected: false, error: 'offline', batch: null });
    expect(select.dataset.optionsState).toBe('error');

    emitActivityState({ loading: false, connected: true, error: '', batch: null });
    expect(select.dataset.optionsState).toBe('ready');
  });

  it('keeps dynamic select transport errors across unrelated renders until recovery', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    emitActivityState({ loading: false, connected: false, error: 'offline', batch: null });
    expect(select.dataset.optionsState).toBe('error');

    select.setAttribute('variant', 'primary');
    await flush();
    expect(select.dataset.optionsState).toBe('error');

    emitActivityState({ loading: false, connected: true, error: '', batch: null });
    expect(select.dataset.optionsState).toBe('ready');
  });

  it('resets dynamic select options when the options binding identity changes', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    await flush();
    expect(select.querySelector('nodel-button')?.textContent).toBe('A');

    select.setAttribute('options-signal', 'OtherSources');
    await flush();
    expect(select.dataset.optionsState).toBe('loading');
    expect(select.querySelectorAll('nodel-button')).toHaveLength(0);
  });

  it('resets dynamic select state on disconnect and reconnect', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    await flush();
    expect(select.querySelector('nodel-button')?.textContent).toBe('A');

    select.remove();
    document.body.appendChild(select);
    await flush();

    expect(select.dataset.optionsState).toBe('loading');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');
  });

  it('uses custom dynamic select labels and effective unavailable state without reflecting disabled', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" options-loading-label="Waiting" options-empty-label="Nothing" options-error-label="Broken"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    expect(select.dataset.optionsState).toBe('loading');
    expect(select.hasAttribute('disabled')).toBe(false);
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(select.querySelector('.nodel-options-status')?.textContent).toBe('Waiting');

    emitSignal('Sources', []);
    await flush();
    expect(select.dataset.optionsState).toBe('empty');
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(select.querySelector('.nodel-options-status')?.textContent).toBe('Nothing');

    emitSignal('Sources', ['A', 'A']);
    await flush();
    expect(select.dataset.optionsState).toBe('error');
    expect(select.querySelector('.nodel-options-status')?.textContent).toBe('Broken');
  });

  it('keeps fallback select options interactive while dynamic options are loading', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    expect(select.dataset.optionsState).toBe('loading');
    expect(trigger.disabled).toBe(false);
    expect(select.querySelector('.nodel-options-status')?.textContent).toBe('');
    expect(select.querySelector('.nodel-select-value')?.textContent).toBe('Fallback');
  });

  it('recovers from a source error before the first dynamic payload', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Sources">
        <nodel-button value="Fallback">Fallback</nodel-button>
      </nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitActivityState({ loading: false, connected: false, error: 'offline', batch: null });
    expect(select.dataset.optionsState).toBe('error');
    expect(select.querySelector('nodel-button')?.textContent).toBe('Fallback');

    emitActivityState({ loading: false, connected: true, error: '', batch: null });
    expect(select.dataset.optionsState).toBe('loading');
    emitSignal('Sources', ['A']);
    await flush();
    expect(select.dataset.optionsState).toBe('ready');
  });

  it('preserves and reactivates a selected select value when dynamic options reintroduce it', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" value="B"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A']);
    await flush();
    expect(select.getAttribute('value')).toBe('B');
    expect(select.querySelector('.nodel-select-value')?.textContent).toBe('B');
    expect(select.querySelector('nodel-button')?.hasAttribute('active')).toBe(false);

    emitSignal('Sources', ['A', { value: 'B', label: 'Bee' }]);
    await flush();
    expect(select.getAttribute('value')).toBe('B');
    expect(select.querySelector('.nodel-select-value')?.textContent).toBe('Bee');
    expect(select.querySelector('nodel-button[value="B"]')?.hasAttribute('active')).toBe(true);
  });

  it('parses dynamic select values with number and json arg types', async () => {
    document.body.innerHTML = `
      <nodel-select options-signal="Numbers" action="SetNumber" arg-type="number"></nodel-select>
      <nodel-select options-signal="Objects" action="SetObject" arg-type="json"></nodel-select>
    `;
    await customElements.whenDefined('nodel-select');
    await flush();

    emitSignal('Numbers', [42]);
    emitSignal('Objects', [{ value: '{"mode":"auto"}', label: 'Auto' }]);
    await flush();

    document.querySelector('nodel-select[action="SetNumber"] nodel-button button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    document.querySelector('nodel-select[action="SetObject"] nodel-button button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();

    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetNumber', { arg: 42 });
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetObject', { arg: { mode: 'auto' } });
  });

  it('keeps dynamic select confirmation, deselect, and action-failure behavior stable', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" action="SetSource" value="A" allow-deselect confirm-text="Change source?"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const confirm = vi.fn((event: Event) => {
      event.preventDefault();
      (event as CustomEvent).detail.resolve(true);
    });
    select.addEventListener('nodel-confirm', confirm);
    emitSignal('Sources', ['A', 'B']);
    await flush();

    select.querySelector('nodel-button[value="A"] button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetSource', { arg: '' });

    actionMock.callNodeAction.mockRejectedValueOnce(new Error('No route'));
    select.querySelector('nodel-button[value="B"] button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();
    expect(select.getAttribute('value')).toBe('');
  });

  it('does not duplicate dynamic select nodes across repeated updates and attribute renders', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    emitSignal('Sources', ['A', 'B']);
    await flush();
    select.setAttribute('variant', 'primary');
    emitSignal('Sources', ['B', 'A']);
    emitSignal('Sources', ['B', 'A']);
    await flush();

    expect(Array.from(select.querySelectorAll('nodel-button')).map((option) => option.getAttribute('value'))).toEqual(['B', 'A']);
  });

  it('supports select keyboard navigation through dynamic options', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" action="SetSource"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    emitSignal('Sources', ['A', 'B', 'C']);
    await flush();

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await flush();
    expect(document.activeElement).toBe(select.querySelector('nodel-button[value="A"] button'));

    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(select.querySelector('nodel-button[value="C"] button'));
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(select.querySelector('nodel-button[value="A"] button'));
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(select.querySelector('nodel-button[value="C"] button'));
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetSource', { arg: 'C' });
    expect(select.hasAttribute('open')).toBe(false);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await flush();
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(select.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('supports select trigger keys, Space selection, and Tab close', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" action="SetSource"></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    emitSignal('Sources', ['A', 'B']);
    await flush();

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(select.hasAttribute('open')).toBe(true);
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(select.hasAttribute('open')).toBe(false);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await flush();
    expect(document.activeElement).toBe(select.querySelector('nodel-button[value="B"] button'));
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await flush();
    expect(actionMock.callNodeAction).toHaveBeenCalledWith('SetSource', { arg: 'B' });

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await flush();
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(select.hasAttribute('open')).toBe(false);
  });

  it('returns focus to the select trigger when focused dynamic options become empty', async () => {
    document.body.innerHTML = '<nodel-select options-signal="Sources" open></nodel-select>';
    await customElements.whenDefined('nodel-select');
    await customElements.whenDefined('nodel-button');
    await flush();

    const select = document.querySelector('nodel-select') as HTMLElement;
    const trigger = select.querySelector('.nodel-select-trigger') as HTMLButtonElement;
    emitSignal('Sources', ['A']);
    await flush();
    (select.querySelector('nodel-button[value="A"] button') as HTMLButtonElement).focus();

    emitSignal('Sources', []);
    await flush();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
  });
});

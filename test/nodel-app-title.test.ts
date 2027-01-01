import { NODEL_APP_TITLE_CHANGE, type NodelAppTitleChangeDetail } from '../src/data/app-title';
import { installControlRuntime, type NodelControlSignalState } from '../src/data/control-runtime';
import '../src/components/nodel-app';
import '../src/components/nodel-page';
import '../src/components/nodel-toolbar';
import { flush } from './helpers';

describe('nodel-app signal title', () => {
  const signalListener: { value: ((state: NodelControlSignalState) => void) | null } = { value: null };
  let dispose: () => void;
  let restoreRuntime: (() => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = 'Initial';
    window.history.replaceState(undefined, '', '/');
    signalListener.value = null;
    dispose = vi.fn<() => void>();
    restoreRuntime = installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, listener) => {
        signalListener.value = listener;
        return { dispose };
      }
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    restoreRuntime?.();
    restoreRuntime = null;
  });

  function emit(alias: string, arg: unknown) {
    signalListener.value?.({
      loading: false,
      connected: true,
      error: '',
      entries: [{ seq: 1, timestamp: '', source: 'local', type: 'event', alias, arg }]
    });
  }

  it('updates the document and default toolbar title from an explicit signal', async () => {
    document.body.innerHTML = '<nodel-app signal="DisplayTitle"><nodel-toolbar></nodel-toolbar><nodel-page title="Page"></nodel-page></nodel-app>';
    emit('DisplayTitle', 'Gallery East');
    await flush();

    expect(document.title).toBe('Gallery East');
    expect(document.querySelector('[data-toolbar-title]')?.textContent).toBe('Gallery East');
    expect((document.querySelector('[data-toolbar-title]') as HTMLElement).hidden).toBe(false);
  });

  it('keeps an explicit toolbar title as the visible override', async () => {
    document.body.innerHTML = '<nodel-app signals="DisplayTitle:title"><nodel-toolbar title="Operator Console"></nodel-toolbar><nodel-page title="Page"></nodel-page></nodel-app>';
    emit('DisplayTitle', 'Gallery East');
    await flush();

    expect(document.title).toBe('Gallery East');
    expect(document.querySelector('[data-toolbar-title]')?.textContent).toBe('Operator Console');
  });

  it('makes a synchronous initial title available when the toolbar connects', async () => {
    restoreRuntime?.();
    restoreRuntime = installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, listener) => {
        listener({
          loading: false,
          connected: true,
          error: '',
          entries: [{ seq: 1, timestamp: '', source: 'local', type: 'event', alias: 'DisplayTitle', arg: 'Initial signal title' }]
        });
        return { dispose };
      }
    });
    document.body.innerHTML = '<nodel-app signal="DisplayTitle"><nodel-toolbar></nodel-toolbar><nodel-page title="Page"></nodel-page></nodel-app>';
    await flush();

    expect(document.title).toBe('Initial signal title');
    expect(document.querySelector('[data-toolbar-title]')?.textContent).toBe('Initial signal title');
  });

  it('keeps the title for equivalent bindings and resets it before replaying a real change', async () => {
    restoreRuntime?.();
    let replayAlias = 'DisplayTitle';
    const subscribeSignals = vi.fn((_element: HTMLElement, listener: (state: NodelControlSignalState) => void) => {
      signalListener.value = listener;
      emit(replayAlias, replayAlias === 'DisplayTitle' ? 'Gallery East' : 'Gallery West');
      return { dispose };
    });
    restoreRuntime = installControlRuntime({ callAction: vi.fn(), subscribeSignals });
    document.body.innerHTML = '<nodel-app title="Static" signal="DisplayTitle"><nodel-toolbar></nodel-toolbar></nodel-app>';
    await flush();
    const app = document.querySelector('nodel-app')!;
    const toolbarTitle = app.querySelector('[data-toolbar-title]')!;
    const changes: Array<string | null> = [];
    app.addEventListener(NODEL_APP_TITLE_CHANGE, (event) => changes.push((event as CustomEvent<NodelAppTitleChangeDetail>).detail.title));

    app.setAttribute('signals', 'Display Title:title');
    expect(document.title).toBe('Gallery East');
    expect(toolbarTitle.textContent).toBe('Gallery East');
    app.removeAttribute('signal');
    expect(document.title).toBe('Gallery East');
    expect(toolbarTitle.textContent).toBe('Gallery East');
    expect(changes).toEqual([]);
    expect(subscribeSignals).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();

    replayAlias = 'OtherTitle';
    app.setAttribute('signals', 'Other Title:title');
    expect(changes).toEqual([null, 'Gallery West']);
    expect(document.title).toBe('Gallery West');
    expect(toolbarTitle.textContent).toBe('Gallery West');
    expect(subscribeSignals).toHaveBeenCalledTimes(2);

    app.removeAttribute('signals');
    expect(changes).toEqual([null, 'Gallery West', null]);
    expect(document.title).toBe('Static');
    expect(toolbarTitle.textContent).not.toBe('Gallery West');
    expect(subscribeSignals).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('stops synchronous replay when a title listener rebinds the app', () => {
    restoreRuntime?.();
    restoreRuntime = installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, listener) => {
        listener({ loading: false, connected: true, error: '', entries: [
          { seq: 1, timestamp: '', source: 'local', type: 'event', alias: 'Old', arg: 'First' },
          { seq: 2, timestamp: '', source: 'local', type: 'event', alias: 'New', arg: 'Current' },
          { seq: 3, timestamp: '', source: 'local', type: 'event', alias: 'Old', arg: 'Stale' }
        ] });
        return { dispose };
      }
    });
    const app = document.createElement('nodel-app');
    app.setAttribute('signal', 'Old');
    const changes: Array<string | null> = [];
    app.addEventListener(NODEL_APP_TITLE_CHANGE, (event) => {
      const { title } = (event as CustomEvent<NodelAppTitleChangeDetail>).detail;
      changes.push(title);
      if (title === 'First') app.setAttribute('signal', 'New');
    });
    document.body.append(app);

    expect(changes).toEqual(['First', null, 'Current']);
    expect(document.title).toBe('Current');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('does not make the legacy Title alias globally special', async () => {
    document.body.innerHTML = '<nodel-app title="Static"><nodel-toolbar></nodel-toolbar><nodel-page title="Page"></nodel-page></nodel-app>';
    await flush();

    expect(signalListener.value).toBeNull();
    expect(document.title).toBe('Static');
  });

  it('disposes title subscriptions on disconnect', async () => {
    document.body.innerHTML = '<nodel-app signal="DisplayTitle"><nodel-page title="Page"></nodel-page></nodel-app>';
    await flush();
    document.querySelector('nodel-app')?.remove();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('does not subscribe to a new title binding if its reset event disconnects the app', () => {
    document.body.innerHTML = '<nodel-app signal="DisplayTitle"></nodel-app>';
    const app = document.querySelector('nodel-app')!;
    const initialListener = signalListener.value;
    emit('DisplayTitle', 'Gallery East');
    app.addEventListener(NODEL_APP_TITLE_CHANGE, () => app.remove(), { once: true });

    app.setAttribute('signal', 'OtherTitle');
    expect(app.isConnected).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
    expect(signalListener.value).toBe(initialListener);
  });

  it('clears stale signal titles when bindings change while disconnected', async () => {
    document.body.innerHTML = '<nodel-app signal="DisplayTitle"><nodel-toolbar></nodel-toolbar><nodel-page title="Page"></nodel-page></nodel-app>';
    emit('DisplayTitle', 'Old signal title');
    await flush();
    const app = document.querySelector('nodel-app')!;
    app.remove();
    app.removeAttribute('signal');
    app.setAttribute('title', 'Reconnected title');
    document.body.append(app);
    await flush();

    expect(document.title).toBe('Reconnected title');
    expect(document.querySelector('[data-toolbar-title]')?.textContent).not.toBe('Old signal title');
    expect((app as HTMLElement & { getSignalTitle(): string | null }).getSignalTitle()).toBeNull();
  });
});

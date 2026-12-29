import { captureBindingInvalidation, subscribeBindingInvalidations } from '../src/data/binding-invalidation';

class MockChannel extends EventTarget {
  static instances = new Set<MockChannel>();

  constructor(readonly name: string) {
    super();
    MockChannel.instances.add(this);
  }

  postMessage(data: unknown, origin = window.location.origin) {
    for (const recipient of MockChannel.instances) {
      if (recipient !== this && recipient.name === this.name) {
        recipient.dispatchEvent(new MessageEvent('message', { origin, data }));
      }
    }
  }

  close() {
    MockChannel.instances.delete(this);
  }
}

describe('binding invalidation transport', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/nodes/Front+Room+%28owner%29/');
    vi.stubGlobal('BroadcastChannel', MockChannel);
  });

  afterEach(() => {
    MockChannel.instances.clear();
    document.querySelector('base')?.remove();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  });

  it('delivers a single normalized owner across both paths, without payload or URLs', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeBindingInvalidations(window, listener);
    const observed = new MockChannel('nodel-binding-invalidation-v1');
    const inspect = vi.fn<(event: MessageEvent<unknown>) => void>();
    observed.addEventListener('message', (event) => inspect(event as MessageEvent<unknown>));

    const publish = captureBindingInvalidation(window);
    expect(publish).not.toBeNull();
    expect(listener).not.toHaveBeenCalled();
    publish?.();
    publish?.();
    expect(listener.mock.calls).toEqual([['FrontRoom']]);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(JSON.parse(inspect.mock.calls[0]![0].data as string)).toEqual({
      version: 1, scope: 'nodel-root', name: 'FrontRoom', id: expect.stringMatching(/^[a-f0-9]{32}$/)
    });

    unsubscribe();
    unsubscribe();
    expect(MockChannel.instances).toEqual(new Set([observed]));
    captureBindingInvalidation(window)?.();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each(['/Nodes/FrontRoom/', '/NODES/FrontRoom/'])('publishes the owner for a case-insensitive route prefix: %s', (path) => {
    history.replaceState(null, '', path);
    const listener = vi.fn();
    const unsubscribe = subscribeBindingInvalidations(window, listener);
    try {
      captureBindingInvalidation(window)?.();
      expect(listener.mock.calls).toEqual([['FrontRoom']]);
    } finally {
      unsubscribe();
    }
  });

  it('drops wrong origin, scope, version, size, malformed names and extra fields', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeBindingInvalidations(window, listener);
    const channel = new MockChannel('nodel-binding-invalidation-v1');
    const envelope = { version: 1, scope: 'nodel-root', name: 'FrontRoom', id: 'a'.repeat(32) };

    channel.postMessage(JSON.stringify(envelope), 'http://another-origin.invalid');
    channel.postMessage(envelope);
    channel.postMessage('{');
    for (const change of [
      { scope: 'other-runtime' }, { version: 2 }, { id: 1 }, { id: 'a'.repeat(2000) }, { url: '/REST' },
      { name: 'not reduced' }, { name: '' }, { name: 'FrontRoom\ud800' }, { name: 'a'.repeat(1025) }, { name: '/nodes/FrontRoom/' }
    ]) channel.postMessage(JSON.stringify({ ...envelope, ...change }));
    expect(listener).not.toHaveBeenCalled();

    channel.postMessage(JSON.stringify(envelope));
    channel.postMessage(JSON.stringify(envelope));
    expect(listener.mock.calls).toEqual([['FrontRoom']]);
    unsubscribe();
  });

  it.each([undefined, class BlockedChannel { constructor() { throw new Error('Blocked'); } }])(
    'still delivers in the document when the channel is unavailable (%s)', (Channel) => {
      vi.stubGlobal('BroadcastChannel', Channel);
      const listener = vi.fn();
      const unsubscribe = subscribeBindingInvalidations(window, listener);
      captureBindingInvalidation(window)?.();
      expect(listener.mock.calls).toEqual([['FrontRoom']]);
      unsubscribe();
    }
  );

  it.each([
    '/other-runtime/nodes/FrontRoom/', '/other-runtime/Nodes/FrontRoom/', '/Nodes/Room%2FElsewhere/',
    '/nodes/%ZZ/', '/nodes/%ED%A0%80/', '/nodes/%00Room/', '/nodes/Room%2FElsewhere/',
    '/nodes/Room%5CElsewhere/', '/nodes/Room%252FElsewhere/', '/nodes/Room%3FElsewhere/', '/nodes/Room%23Elsewhere/',
    '/nodes/Room%F0%9F%8C%9F/', '/nodes/%28comment%29/', '/nodes/Room', '/nodes/Room/subpath/index.html'
  ])('does not capture an invalid or mismatched save path: %s', (path) => {
    history.replaceState(null, '', path);
    expect(captureBindingInvalidation(window)).toBeNull();
  });

  it.each(['/nodes/OtherNode/', '/other-runtime/nodes/FrontRoom/', 'https://other-runtime.invalid/'])('rejects a mismatched base: %s', (href) => {
    const base = document.createElement('base');
    base.href = href;
    document.head.append(base);
    expect(captureBindingInvalidation(window)).toBeNull();
  });

  it('suppresses an acknowledgment when the active node has changed', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeBindingInvalidations(window, listener);
    const publish = captureBindingInvalidation(window);
    history.replaceState(null, '', '/nodes/OtherNode/');
    publish?.();
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

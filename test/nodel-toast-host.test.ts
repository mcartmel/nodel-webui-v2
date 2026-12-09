import { MAX_NODEL_TOASTS, type NodelToastHost } from '../src/components/nodel-toast-host';

describe('nodel-toast-host', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mountToastHost() {
    document.body.innerHTML = '<nodel-toast-host></nodel-toast-host>';
    return document.querySelector('nodel-toast-host') as NodelToastHost;
  }

  it('renders toast message, detail, and tone', () => {
    const host = mountToastHost();

    host.show({
      message: 'File saved',
      detail: 'script.py',
      tone: 'success'
    });

    const toast = document.querySelector<HTMLElement>('.nodel-toast')!;
    expect(toast.textContent).toContain('File saved');
    expect(toast.textContent).toContain('script.py');
    expect(toast.className).toContain('nodel-toast-success');
    expect(toast.getAttribute('role')).toBe('group');
    expect(toast.hasAttribute('aria-live')).toBe(false);
    expect(toast.getAttribute('aria-labelledby')).toBe(toast.querySelector('.nodel-toast-message')?.id);
    expect(toast.querySelector('[data-icon="circle-check"]')).not.toBeNull();
  });

  it('auto-dismisses timed toasts', async () => {
    const host = mountToastHost();

    host.show({ message: 'Saved', durationMs: 20 });
    expect(document.body.textContent).toContain('Saved');

    await vi.advanceTimersByTimeAsync(20);

    expect(document.body.textContent).not.toContain('Saved');
    expect(host.hidden).toBe(false);
    expect(host.querySelector('[data-toast-list]')?.hasAttribute('hidden')).toBe(true);
  });

  it('keeps persistent toasts until dismissed or updated', async () => {
    const host = mountToastHost();

    host.show({ id: 'reload', message: 'Refreshing view...', persistent: true });
    await vi.advanceTimersByTimeAsync(10000);
    expect(document.body.textContent).toContain('Refreshing view...');

    host.show({ id: 'reload', message: 'View is up to date.', tone: 'success', durationMs: 20 });
    expect(document.querySelector('.nodel-toast-message')?.textContent).not.toContain('Refreshing view...');
    expect(document.body.textContent).toContain('View is up to date.');

    await vi.advanceTimersByTimeAsync(20);
    expect(document.body.textContent).not.toContain('View is up to date.');
  });

  it('renders multiple toasts and dismisses one at a time', () => {
    const host = mountToastHost();

    const firstId = host.show({ message: 'First', persistent: true });
    host.show({ message: 'Second', persistent: true });

    expect(document.querySelectorAll('.nodel-toast')).toHaveLength(2);
    host.dismiss(firstId);

    expect(document.querySelectorAll('.nodel-toast')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('First');
    expect(document.body.textContent).toContain('Second');
  });

  it('uses the persistent assertive announcer for danger toasts', () => {
    const host = mountToastHost();

    host.show({ message: 'Failed', tone: 'danger' });

    const toast = document.querySelector<HTMLElement>('.nodel-toast')!;
    expect(toast.getAttribute('role')).toBe('group');
    expect(host.querySelector('[data-toast-announcer="polite"]')).toBeTruthy();
    expect(host.querySelector('[data-toast-announcer="assertive"]')?.getAttribute('aria-atomic')).toBe('true');
    expect(host.querySelector('[data-toast-announcer="assertive"]')?.textContent).toBe('');
    expect(toast.querySelector('[data-icon="circle-xmark"]')).not.toBeNull();
  });

  it('announces each toast id and content update once without per-toast live regions', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const flushFrame = () => frames.splice(0).forEach((callback) => callback(0));
    const host = mountToastHost();
    const polite = host.querySelector<HTMLElement>('[data-toast-announcer="polite"]')!;
    host.show({ id: 'queued', message: 'Saved', detail: 'Room' });
    flushFrame();
    flushFrame();
    expect(polite.textContent).toBe('Saved. Room');
    host.show({ id: 'queued', message: 'Saved', detail: 'Room' });
    flushFrame();
    expect(polite.textContent).toBe('Saved. Room');
    host.show({ id: 'queued', message: 'Updated' });
    flushFrame();
    flushFrame();
    expect(polite.textContent).toBe('Updated');
    expect(host.querySelectorAll('.nodel-toast[aria-live]')).toHaveLength(0);
  });

  it('serializes overlapping polite/assertive updates and drains B/C after in-flight A is removed', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const flushFrame = () => frames.shift()?.(0);
    const host = mountToastHost();
    const polite = host.querySelector<HTMLElement>('[data-toast-announcer="polite"]')!;
    const assertive = host.querySelector<HTMLElement>('[data-toast-announcer="assertive"]')!;
    host.show({ id: 'a', message: 'A' });
    host.show({ id: 'b', message: 'B', tone: 'danger' });
    host.show({ id: 'c', message: 'C' });

    flushFrame(); // clear A
    expect(polite.textContent).toBe('');
    expect(assertive.textContent).toBe('');
    flushFrame(); // set A
    expect(polite.textContent).toBe('A');
    flushFrame(); // clear B
    flushFrame(); // set B
    expect(assertive.textContent).toBe('B');
    flushFrame(); // clear C
    flushFrame(); // set C
    expect(polite.textContent).toBe('C');

    host.show({ id: 'inflight-a', message: 'in-flight A' });
    host.show({ id: 'queued-b', message: 'queued B' });
    flushFrame(); // clear in-flight A
    host.show({ id: 'inflight-a', message: 'updated A' });
    host.dismiss('inflight-a');
    flushFrame(); // discard removed A and clear queued B
    expect(polite.textContent).toBe('');
    flushFrame(); // set queued B
    expect(polite.textContent).toBe('queued B');
    expect(frames).toHaveLength(0); // neither version of dismissed A is posted

    host.show({ id: 'inflight-a', message: 'updated A' });
    flushFrame();
    flushFrame();
    expect(polite.textContent).toBe('updated A');
    expect(frames).toHaveLength(0);
  });

  it.each(['queued', 'between clear and set'])('delivers each same-ID content change once while %s', (timing) => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const flushFrame = () => {
      expect(frames).toHaveLength(1);
      frames.shift()!(0);
    };
    const host = mountToastHost();
    const polite = host.querySelector<HTMLElement>('[data-toast-announcer="polite"]')!;
    const first = { id: 'same', message: 'Saved', detail: 'Room A' };
    const next = { ...first, detail: 'Room B' };
    host.show(first);
    if (timing === 'between clear and set') flushFrame();
    host.show({ ...first, persistent: true }); // same content, even if other toast options change
    host.show({ ...first, id: 'other' }); // same text, distinct toast
    host.show(next);
    host.show(next);
    host.show(first); // returning to earlier content is a new transition

    if (timing === 'queued') flushFrame();
    expect(polite.textContent).toBe('');
    flushFrame();
    expect(polite.textContent).toBe('Saved. Room A');
    for (const text of ['Saved. Room A', 'Saved. Room B', 'Saved. Room A']) {
      flushFrame();
      expect(polite.textContent).toBe('');
      flushFrame();
      expect(polite.textContent).toBe(text);
    }
    host.show(first);
    expect(frames).toHaveLength(0);
  });

  it('keeps visual-only saved toasts while suppressing redundant live-region writes', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const host = mountToastHost();
    host.show({ message: 'Parameters saved', announce: false });
    expect(host.querySelector('.nodel-toast-message')?.textContent).toBe('Parameters saved');
    expect(frames).toHaveLength(0);
  });

  it('keeps a retained visual-only toast silent on reconnect', async () => {
    const host = mountToastHost();
    host.show({ id: 'saved', message: 'Earlier announcement', persistent: true });
    await vi.advanceTimersByTimeAsync(50);
    const polite = host.querySelector('[data-toast-announcer="polite"]')!;
    const assertive = host.querySelector('[data-toast-announcer="assertive"]')!;
    expect(polite.textContent).toBe('Earlier announcement');

    host.show({ id: 'saved', message: 'Saved without announcement', persistent: true, announce: false });
    host.remove();
    document.body.append(host);
    expect(host.querySelector('.nodel-toast-message')?.textContent).toBe('Saved without announcement');
    expect(polite.textContent).toBe('');
    await vi.advanceTimersByTimeAsync(50);
    expect(polite.textContent).toBe('');
    expect(assertive.textContent).toBe('');
  });

  it('uses unique internal message labels across hosts and arbitrary caller IDs', () => {
    const first = mountToastHost();
    first.show({ id: 'room one', message: 'First host' });
    const second = document.createElement('nodel-toast-host') as NodelToastHost;
    document.body.append(second);
    second.show({ id: 'room one', message: 'Second host' });
    const labels = Array.from(document.querySelectorAll<HTMLElement>('.nodel-toast')).map((toast) => toast.getAttribute('aria-labelledby'));
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) expect(document.getElementById(label!)).toBeTruthy();
  });

  it('moves only toast-owned focus to the next close button or prior focus on expiry', async () => {
    const prior = document.createElement('button');
    prior.textContent = 'Prior';
    document.body.append(prior);
    prior.focus();
    const host = document.createElement('nodel-toast-host') as NodelToastHost;
    document.body.append(host);
    const first = host.show({ id: 'first', message: 'First', persistent: true });
    host.show({ id: 'second', message: 'Second', persistent: true });
    const firstClose = host.querySelector<HTMLButtonElement>(`[data-toast-dismiss="${first}"]`)!;
    firstClose.focus();
    host.dismiss(first);
    expect(document.activeElement).toBe(host.querySelector('[data-toast-dismiss="second"]'));

    prior.focus();
    host.dismiss('second');
    expect(document.activeElement).toBe(prior);

    host.show({ id: 'expires', message: 'Expires', durationMs: 10, persistent: false });
    const expiresClose = host.querySelector<HTMLButtonElement>('[data-toast-dismiss="expires"]')!;
    expiresClose.focus();
    await vi.advanceTimersByTimeAsync(10);
    expect(document.activeElement).toBe(prior);
  });

  it('preserves a focused close button across toast updates and does not steal moved focus', () => {
    const host = mountToastHost();
    host.show({ id: 'stable', message: 'Before', persistent: true });
    const close = host.querySelector<HTMLButtonElement>('[data-toast-dismiss="stable"]')!;
    close.focus();
    host.show({ id: 'stable', message: 'After', persistent: true });
    expect(document.activeElement).toBe(host.querySelector('[data-toast-dismiss="stable"]'));
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    host.dismiss('stable');
    expect(document.activeElement).toBe(outside);
  });

  it('drops transient toasts but retains persistent toasts across reconnect', () => {
    const host = mountToastHost();
    const transientId = host.show({ message: 'Transient' });
    const persistentId = host.show({ message: 'Persistent', persistent: true });
    const focusReferences = (host as unknown as { previousFocus: Map<string, Element | null> }).previousFocus;
    expect(focusReferences.size).toBeGreaterThan(0);

    host.remove();
    expect(focusReferences.has(transientId)).toBe(false);
    expect(focusReferences.has(persistentId)).toBe(true);
    expect(host.show({ message: 'Detached' })).toBe('');
    document.body.append(host);

    expect(host.textContent).not.toContain('Transient');
    expect(host.textContent).toContain('Persistent');
    expect(host.textContent).not.toContain('Detached');
  });

  it('bounds persistent toasts with deterministic oldest-first eviction', () => {
    const host = mountToastHost();

    for (let index = 0; index < MAX_NODEL_TOASTS + 3; index += 1) {
      host.show({ id: `persistent-${index}`, message: `Persistent ${index}`, persistent: true });
    }

    const messages = Array.from(document.querySelectorAll('.nodel-toast-message')).map((node) => node.textContent?.trim());
    expect(document.querySelectorAll('.nodel-toast')).toHaveLength(MAX_NODEL_TOASTS);
    expect(messages).not.toContain('Persistent 0');
    expect(messages).not.toContain('Persistent 1');
    expect(messages).not.toContain('Persistent 2');
    expect(messages).toContain(`Persistent ${MAX_NODEL_TOASTS + 2}`);
  });

  it('moves focus to the next toast when a limit eviction removes its focused toast', () => {
    const host = mountToastHost();
    for (let index = 0; index < MAX_NODEL_TOASTS - 1; index += 1) {
      host.show({ id: `limit-${index}`, message: `Limit ${index}`, persistent: true });
    }
    host.show({ id: 'formerly-last', message: 'Former last', durationMs: 60000 });
    host.querySelector<HTMLButtonElement>('[data-toast-dismiss="formerly-last"]')!.focus();
    host.show({ id: 'limit-overflow', message: 'Overflow', persistent: true });
    expect(document.activeElement).toBe(host.querySelector('[data-toast-dismiss="limit-overflow"]'));
    expect(host.querySelectorAll('.nodel-toast')).toHaveLength(MAX_NODEL_TOASTS);
  });

  it('replaces a persistent toast with a transient timer at capacity', async () => {
    const host = mountToastHost();
    for (let index = 0; index < MAX_NODEL_TOASTS; index += 1) {
      host.show({ id: `toast-${index}`, message: `Persistent ${index}`, persistent: true });
    }

    host.show({ id: 'toast-0', message: 'Now transient', durationMs: 20 });
    await vi.advanceTimersByTimeAsync(20);

    expect(host.textContent).not.toContain('Now transient');
    expect(document.querySelectorAll('.nodel-toast')).toHaveLength(MAX_NODEL_TOASTS - 1);
  });
});

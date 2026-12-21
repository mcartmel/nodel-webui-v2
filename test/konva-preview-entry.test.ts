// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const doubles = vi.hoisted(() => ({
  session: { resume: vi.fn(), suspend: vi.fn(), offline: vi.fn(), dispose: vi.fn() },
  createPreviewSession: vi.fn(),
  createTopologyStartupShell: vi.fn(() => ({}))
}));

vi.mock('../src/experiments/konva-canvas/preview-session', () => ({ createPreviewSession: doubles.createPreviewSession }));
vi.mock('../src/experiments/konva-canvas/startup-shell', () => ({
  createTopologyStartupShell: doubles.createTopologyStartupShell,
  previewWaitMs: () => 0
}));

function pageTransition(type: 'pagehide' | 'pageshow', persisted: boolean) {
  window.dispatchEvent(new PageTransitionEvent(type, { persisted }));
}

describe('standalone topology offline lifecycle', () => {
  let online: boolean;
  let hidden: boolean;

  function network(next: boolean) {
    online = next;
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  }

  function visibility(nextHidden: boolean) {
    hidden = nextHidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(() => {
    online = true;
    hidden = false;
    vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.resetModules();
    vi.clearAllMocks();
    doubles.createPreviewSession.mockReturnValue(doubles.session);
    history.replaceState(null, '', '/standalone.html?source=local');
    document.body.innerHTML = '<main class="experiment-shell"></main>';
  });

  afterEach(() => {
    pageTransition('pagehide', false);
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.each([['local', '?source=local'], ['synthetic', '']])('defers %s startup while initially offline', async (source, query) => {
    history.replaceState(null, '', `/standalone.html${query}`);
    online = false;
    await import('../src/experiments/konva-canvas/preview-entry');

    expect(doubles.createTopologyStartupShell).toHaveBeenCalledWith(expect.anything(), window, expect.any(Number), 0,
      { localMode: source === 'local', standalone: true, suspended: true });
    const visible = doubles.createPreviewSession.mock.calls[0]![2].visible as () => boolean;
    expect(visible()).toBe(false);
    visibility(false);
    window.dispatchEvent(new Event('online')); // The event alone can't override navigator.onLine.
    expect(doubles.session.resume).not.toHaveBeenCalled();

    network(true);
    network(true);
    visibility(false);
    expect(visible()).toBe(true);
    expect(doubles.session.resume).toHaveBeenCalledTimes(1);
    expect(doubles.session.suspend).not.toHaveBeenCalled();
    expect(doubles.createPreviewSession).toHaveBeenCalledTimes(1);
  });

  it('pauses once on outage and resumes the same session only when visible', async () => {
    await import('../src/experiments/konva-canvas/preview-entry');
    expect(doubles.session.resume).toHaveBeenCalledTimes(1);

    const visible = doubles.createPreviewSession.mock.calls[0]![2].visible as () => boolean;
    online = false;
    expect(visible()).toBe(false); // Asynchronous session work checks the live gate, even before the event.
    network(false);
    network(false);
    visibility(true);
    network(true);
    expect(doubles.session.suspend).toHaveBeenCalledTimes(1);
    expect(doubles.session.resume).toHaveBeenCalledTimes(1);

    visibility(false);
    network(true);
    expect(doubles.session.resume).toHaveBeenCalledTimes(2);
    expect(doubles.createPreviewSession).toHaveBeenCalledTimes(1);
    expect(doubles.session.dispose).not.toHaveBeenCalled();
  });

  it('waits for both BFCache restoration and connectivity, then removes listeners on disposal', async () => {
    await import('../src/experiments/konva-canvas/preview-entry');
    pageTransition('pagehide', true);
    expect(doubles.session.offline).not.toHaveBeenCalled();
    network(false);
    expect(doubles.session.offline).toHaveBeenCalledTimes(1);
    pageTransition('pageshow', true);
    expect(doubles.session.suspend).toHaveBeenCalledTimes(1);
    expect(doubles.session.resume).toHaveBeenCalledTimes(1);

    network(true);
    pageTransition('pageshow', true);
    expect(doubles.session.resume).toHaveBeenCalledTimes(2);

    pageTransition('pagehide', false);
    network(false);
    network(true);
    pageTransition('pageshow', true);
    visibility(false);
    expect(doubles.session.suspend).toHaveBeenCalledTimes(2);
    expect(doubles.session.resume).toHaveBeenCalledTimes(2);
    expect(doubles.session.dispose).toHaveBeenCalledTimes(1);
    expect(doubles.session.offline).toHaveBeenCalledTimes(1);
    expect(window.topologyStartupShell).toBeUndefined();
  });
});

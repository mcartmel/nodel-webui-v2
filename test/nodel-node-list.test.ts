import { flush, flushMicrotasks, waitFor } from './helpers';
import '../src/components/nodel-node-list';
import '../src/components/nodel-text';
import { getJQuery } from '../src/jsviews/jsviews-runtime';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected test fixture value');
  return value;
}

async function advanceFilterDebounce() {
  await vi.advanceTimersByTimeAsync(200);
  for (let i = 0; i < 5; i += 1) {
    await flushMicrotasks();
  }
}

describe('nodel-node-list', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState(undefined, '', '/');
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders flat local node links with host count, filtering, and pagination', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/REST') {
        return new Response(JSON.stringify({
          nodes: {
            alpha: { name: 'Alpha Node (Test)' },
            beta: { name: 'Beta Node' }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999" page-size="10"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');

    await waitFor(
      () => document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length === 2,
      { attempts: 20, intervalMs: 25 }
    );

    const links = document.querySelectorAll('nodel-node-list a.nodel-node-list-item');
    const collection = document.querySelector('nodel-node-list ul.nodel-node-list-items');
    expect(links.length).toBe(2);
    expect(collection?.children).toHaveLength(2);
    expect(Array.from(collection?.children ?? []).every((child) => child.tagName === 'LI')).toBe(true);
    expect(collection?.classList.contains('nodel-list')).toBe(false);
    expect(collection?.querySelector('nodel-host-icon, .nodel-list-item-affordance')).toBeNull();
    expect(required(links[0]).getAttribute('href')).toBe('/nodes/AlphaNode/');
    expect(required(links[0]).textContent).not.toContain('localhost');
    expect(document.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe(`2 nodes on ${window.location.host}`);
    expect(document.querySelector('.nodel-node-list-controls')?.contains(document.querySelector('.nodel-node-list-total'))).toBe(false);
    expect(Array.from(links).every((link) => link.textContent?.includes(window.location.host) === false)).toBe(true);
    const component = document.querySelector('nodel-node-list') as unknown as { state: { localHost: string } };
    getJQuery().observable(component.state).setProperty('localHost', ' on device&amp;name');
    expect(document.querySelector('.nodel-node-list-local-host')?.textContent).toBe(' on device&amp;name');

    const filter = document.querySelector('.nodel-node-list-filter') as HTMLInputElement;
    expect(filter.placeholder).toBe('Filter nodes');
    expect(document.querySelector('.nodel-node-list-show')?.getAttribute('aria-label')).toBe('Rows per page');
    expect(document.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe('2 nodes on device&amp;name');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    filter.value = 'beta';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.body.textContent).not.toContain('Loading...');
    expect(document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length).toBe(2);
    await advanceFilterDebounce();

    expect(document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length).toBe(1);
    expect(document.body.textContent).not.toContain('Loading...');
    expect(document.body.textContent).toContain('Beta Node');
    const highlighted = document.querySelector('.nodel-node-list-name strong');
    expect(highlighted?.textContent).toBe('Beta');

    filter.value = 'missing';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await advanceFilterDebounce();

    expect(document.querySelectorAll('nodel-node-list a.nodel-node-list-item')).toHaveLength(0);
    expect(document.querySelector('nodel-node-list .nodel-node-list-items')).toBeNull();
    expect(document.querySelector('.nodel-node-list-empty')?.textContent).toBe('No nodes match this filter.');
    expect(document.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe('0 nodes on device&amp;name');

    document.querySelector('nodel-node-list')?.remove();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('renders a no-nodes state after an empty successful load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => (
      new Response(JSON.stringify({ nodes: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }) as never
    )) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');

    await waitFor(() => document.querySelector('.nodel-node-list-empty') !== null);

    expect(document.querySelector('.nodel-node-list-empty')?.textContent).toBe('No nodes available.');
    expect(document.querySelector('nodel-node-list .nodel-node-list-items')).toBeNull();
    expect(document.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe(`0 nodes on ${window.location.host}`);
    expect(document.body.textContent).not.toContain('Loading...');
  });

  it('displays malformed backend names without deriving a replacement-character link', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/REST') {
        return new Response(JSON.stringify({ nodes: { malformed: { name: 'Node\ud800' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }) as never;
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999"></nodel-node-list>';
    await waitFor(() => Boolean(document.querySelector('nodel-node-list a.nodel-node-list-item')));

    const node = document.querySelector<HTMLAnchorElement>('nodel-node-list a.nodel-node-list-item')!;
    expect(node.textContent).toContain('Node');
    expect(node.getAttribute('href')).toBeNull();
    expect(node.getAttribute('aria-disabled')).toBe('true');
    expect(node.getAttribute('tabindex')).toBe('0');
    expect(node.className).toContain('is-disabled');
    expect(node.className).not.toContain('is-unreachable');
    const name = node.querySelector('.nodel-node-list-name');
    expect(name?.classList.contains('text-nodel-muted')).toBe(true);
    expect(name?.classList.contains('underline')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renders the network list and marks reachability', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        return new Response(JSON.stringify([
          { address: 'http://alpha:8085/nodes/Alpha/', name: 'Alpha', host: 'alpha:8085' },
          { address: 'http://beta:8085/nodes/Beta/', name: 'Alpha', host: 'beta:8085' }
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }

      if (url === 'http://alpha:8085/REST') {
        return new Response('', { status: 200 }) as never;
      }

      if (url === 'http://beta:8085/REST') {
        return new Response('', { status: 503 }) as never;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999" page-size="10"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await flush();
    await flush();
    await flush();

    const component = document.querySelector('nodel-node-list') as unknown as { state: { lst: Array<{ address: string; host: string }> } };
    const betaRow = component.state.lst.find((row) => row.address === 'http://beta:8085/nodes/Beta/');
    expect(betaRow).toBeDefined();
    getJQuery().observable(betaRow!).setProperty('host', 'beta&amp;west:8085');

    const items = document.querySelectorAll('nodel-node-list a.nodel-node-list-item');
    expect(items.length).toBe(2);
    expect(required(items[0]).getAttribute('href')).toBe('http://alpha:8085/nodes/Alpha/');
    expect(required(items[0]).className).not.toContain('is-unreachable');
    expect(required(items[0]).className).not.toContain('is-disabled');
    expect(required(items[0]).getAttribute('data-reachability')).toBe('reachable');
    expect(required(items[1]).getAttribute('data-reachability')).toBe('unreachable');
    expect(required(items[1]).className).toContain('is-unreachable');
    expect(required(items[1]).className).not.toContain('is-disabled');
    expect(document.querySelectorAll('nodel-node-list .nodel-node-list-items > li')).toHaveLength(2);
    expect(required(items[0]).querySelector('.nodel-node-list-name')?.textContent?.trim()).toBe('Alpha');
    expect(required(items[1]).querySelector('.nodel-node-list-name')?.textContent?.trim()).toBe('Alpha');
    expect(required(items[0]).querySelector('.nodel-node-list-host')?.textContent).toBe('alpha:8085');
    expect(required(items[1]).querySelector('.nodel-node-list-host')?.textContent).toBe('beta&amp;west:8085');
    expect(document.querySelectorAll('nodel-node-list nodel-host-icon[aria-hidden="true"] img[alt=""]')).toHaveLength(2);
    expect(required(items[0]).querySelector('.nodel-node-list-reachability')).toBeNull();
    const indicator = required(items[1]).querySelector('.nodel-node-list-reachability');
    expect(indicator?.textContent).toBe('');
    expect(indicator?.getAttribute('aria-label')).toBe('Unreachable');
    expect(indicator?.querySelector('svg[data-icon="link-slash"]')).not.toBeNull();
    expect(document.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe('2 nodes');

    document.querySelector('nodel-node-list')?.remove();
    expect(fetchMock).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://alpha:8085/REST'), expect.objectContaining({ mode: 'no-cors' }));
  });

  it('reconciles duplicate identities and changed endpoints without applying superseded host results', async () => {
    const endpoint = 'http://shared:8085/nodes/Main/';
    const entry = (name: string, node: string, address = endpoint, host = 'shared:8085') => ({ name, node, address, host });
    const alpha = entry('Alpha', 'A');
    const beta = entry('Beta', 'B');
    const stable = entry('Stable', 'C', 'http://stable:8085/nodes/Stable/', 'stable:8085');
    const removed = entry('Removed', 'D', 'http://shared:8085/nodes/Removed/');
    const added = entry('Added', 'E', 'http://shared:8085/nodes/Added/');
    const pending = new Map<string, Array<{ finish(status: number): void; signal: AbortSignal }>>();
    let nextDiscovery!: (rows: object[]) => void;
    let searches = 0;
    const snapshot = (rows: object[]) => new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/REST/nodeURLs') {
        if (++searches === 1) return Promise.resolve(snapshot([alpha, beta, stable, removed]));
        return new Promise<Response>((resolve) => { nextDiscovery = (rows) => resolve(snapshot(rows)); });
      }
      const host = new URL(String(input)).host;
      const probes = pending.get(host) ?? [];
      pending.set(host, probes);
      return new Promise<Response>((resolve) => {
        probes.push({ finish: (status) => resolve(new Response('', { status })), signal: init!.signal! });
      });
    }));

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999"></nodel-node-list>';
    const list = document.querySelector('nodel-node-list')!;
    const anchors = () => Array.from(list.querySelectorAll<HTMLAnchorElement>('.nodel-node-list-item'));
    const models = () => [...(list as unknown as { state: { lst: object[] } }).state.lst];
    const probes = (host: string) => pending.get(host) ?? [];
    const status = (anchor: HTMLAnchorElement) => anchor.dataset.reachability;
    await waitFor(() => pending.size === 2);
    probes('stable:8085')[0]!.finish(503);
    const initialModels = models();
    const [alphaLink, betaLink, stableLink, removedLink] = anchors();
    await waitFor(() => status(stableLink!) === 'unreachable');
    stableLink!.focus();
    const stableIcon = stableLink!.querySelector('img');

    // A new source starts without data, yet refreshing the same scope keeps results mounted.
    list.setAttribute('poll-interval', '999998');
    await waitFor(() => searches === 2);
    expect(anchors()).toEqual([alphaLink, betaLink, stableLink, removedLink]);
    expect(document.activeElement).toBe(stableLink);
    expect(list.textContent).not.toContain('Loading nodes...');
    nextDiscovery([beta, { ...alpha, name: 'Alpha edited', host: 'SHARED:8085', node: 'Z' }, stable, added]);
    await waitFor(() => probes('shared:8085').length === 2 && probes('stable:8085').length === 2);

    expect(models().map((model) => (model as {name: string}).name)).toEqual(['Beta', 'Stable', 'Added', 'Alpha edited']);
    const [currentBeta, currentStable, addedLink, currentAlpha] = anchors();
    expect(anchors().map((anchor) => anchor.querySelector('.nodel-node-list-name')?.textContent)).toEqual(['Beta', 'Stable', 'Added', 'Alpha edited']);
    expect(currentBeta).toBe(betaLink);
    expect(currentAlpha).toBe(alphaLink);
    expect(currentStable).toBe(stableLink);
    expect(models()[0]).toBe(initialModels[1]);
    expect(models()[1]).toBe(initialModels[2]);
    expect(models()[3]).toBe(initialModels[0]);
    expect(removedLink?.isConnected).toBe(false);
    expect(addedLink).not.toBe(removedLink);
    expect(document.activeElement).toBe(stableLink);
    expect(stableLink?.querySelector('img')).toBe(stableIcon);
    expect(currentAlpha?.textContent).toContain('Alpha edited');
    expect(anchors().map(status)).toEqual(['unknown', 'unreachable', 'unknown', 'unknown']);

    const old = probes('shared:8085')[0]!;
    expect(old.signal.aborted).toBe(true);
    old.finish(503);
    await flush();
    expect(anchors().map(status)).toEqual(['unknown', 'unreachable', 'unknown', 'unknown']);

    probes('shared:8085')[1]!.finish(503);
    await waitFor(() => status(addedLink!) === 'unreachable');
    expect(anchors().map(status)).toEqual(['unreachable', 'unreachable', 'unreachable', 'unreachable']);
    expect(probes('shared:8085')).toHaveLength(2);
    expect(anchors()[0]).toBe(betaLink);
    expect(anchors()[2]).toBe(addedLink);
    expect(document.activeElement).toBe(stableLink);

    stableLink!.focus();
    list.setAttribute('poll-interval', '999997');
    await waitFor(() => searches === 3);
    nextDiscovery([beta, added]);
    await waitFor(() => anchors().length === 2);
    expect(stableLink?.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('displays scoped IPv6 discovery entries without navigation or reachability probes', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/REST/nodeURLs') {
        return new Response(JSON.stringify([
          { address: 'http://fe80::1%EtherNet0:8085/nodes/Scoped/', name: 'Scoped', host: 'fe80::1%EtherNet0:8085' },
          { address: 'http://::1:8085/nodes/IPv6/', name: 'IPv6', host: '::1:8085' }
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }
      return new Response('', { status: 200 }) as never;
    });
    const fetchMock = fetchSpy as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await waitFor(() => document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length === 2);

    const scoped = Array.from(document.querySelectorAll<HTMLAnchorElement>('nodel-node-list a.nodel-node-list-item')).find((item) => item.textContent?.includes('Scoped'))!;
    expect(scoped.getAttribute('href')).toBeNull();
    expect(scoped.getAttribute('aria-disabled')).toBe('true');
    expect(scoped.querySelector('.nodel-node-list-host')?.textContent).toContain('fe80::1%EtherNet0:8085');
    expect(fetchSpy.mock.calls.map(([input]) => String(input)).join('\n')).not.toContain('EtherNet0');
  });

  it('preserves a scoped IPv6 display host when discovery omits host', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/REST/nodeURLs') {
        return new Response(JSON.stringify([{ address: 'http://fe80::1%EtherNet0:8085/nodes/Scoped/', name: 'Scoped' }]), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }
      return new Response('', { status: 200 }) as never;
    }) as unknown as typeof fetch);
    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await waitFor(() => Boolean(document.querySelector('nodel-node-list a.nodel-node-list-item')));

    const scoped = document.querySelector<HTMLAnchorElement>('nodel-node-list a.nodel-node-list-item')!;
    expect(scoped.querySelector('.nodel-node-list-host')?.textContent).toContain('fe80::1%EtherNet0:8085');
    expect(scoped.getAttribute('href')).toBeNull();
  });

  it('limits network reachability probes and expands beyond the visible result window in the background', async () => {
    const entries = Array.from({ length: 25 }, (_, index) => {
      const id = index + 1;
      const label = String(id).padStart(2, '0');
      return { address: `http://host-${id}:8085/nodes/Node${label}/`, name: `Node ${label}`, host: `host-${id}:8085` };
    });
    let activeProbes = 0;
    let maxActiveProbes = 0;
    let visibleProbeCompletions = 0;
    let backgroundStartedBeforeVisibleComplete = false;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        return Promise.resolve(new Response(JSON.stringify(entries), { status: 200, headers: { 'Content-Type': 'application/json' } })) as never;
      }
      const match = url.match(/^http:\/\/host-(\d+):8085\/REST$/);
      if (!match) {
        return Promise.reject(new Error(`Unexpected fetch: ${url}`)) as never;
      }
      const id = Number(match[1]);
      activeProbes += 1;
      maxActiveProbes = Math.max(maxActiveProbes, activeProbes);
      expect(init?.mode).toBe('no-cors');
      if (id > 10 && visibleProbeCompletions < 10) {
        backgroundStartedBeforeVisibleComplete = true;
      }
      if (id <= 10) {
        activeProbes -= 1;
        visibleProbeCompletions += 1;
        return Promise.resolve(new Response('', { status: 200 })) as never;
      }
      return new Promise<Response>((resolve) => {
        init?.signal?.addEventListener('abort', () => {
          activeProbes -= 1;
          resolve(new Response(null, { status: 204 }));
        }, { once: true });
      }) as never;
    }) as unknown as typeof fetch;

    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999" page-size="10"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await waitFor(() => document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length === 10);

    expect(visibleProbeCompletions).toBe(10);
    expect(backgroundStartedBeforeVisibleComplete).toBe(false);
    expect(maxActiveProbes).toBeLessThanOrEqual(4);
    document.querySelector('nodel-node-list')?.remove();
  });

  it('holds probe slots across an abort-insensitive refresh generation', async () => {
    const pending = new Map<string, () => void>();
    const abortedSignals: AbortSignal[] = [];
    let activeProbes = 0;
    let maxActiveProbes = 0;
    const searches: string[] = [];
    const entriesFor = (prefix: string) => Array.from({ length: 4 }, (_, index) => ({
      address: `http://${prefix}-${index}:8085/nodes/${prefix}-${index}/`,
      name: `${prefix} ${index}`,
      host: `${prefix}-${index}:8085`
    }));
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        const filter = JSON.parse(String(init?.body)).filter as string;
        searches.push(filter);
        return Promise.resolve(new Response(JSON.stringify(entriesFor(filter ? 'new' : 'old')), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })) as never;
      }
      const host = new URL(url).host;
      activeProbes += 1;
      maxActiveProbes = Math.max(maxActiveProbes, activeProbes);
      abortedSignals.push(init!.signal ?? new AbortController().signal);
      return new Promise<Response>((resolve) => {
        pending.set(host, () => {
          activeProbes -= 1;
          resolve(new Response('', { status: 200 }));
        });
      }) as never;
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999" page-size="10"></nodel-node-list>';
    await waitFor(() => pending.size === 4);
    expect(maxActiveProbes).toBe(4);

    const filter = document.querySelector<HTMLInputElement>('.nodel-node-list-filter')!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    filter.value = 'new';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await advanceFilterDebounce();
    expect(searches).toContain('new');
    expect(document.body.textContent).toContain('new 0');

    expect(abortedSignals.every((signal) => signal.aborted)).toBe(true);
    expect(document.querySelector('nodel-node-list a.nodel-node-list-item')?.getAttribute('data-reachability')).toBe('unknown');
    expect(pending.size).toBe(4);
    expect(maxActiveProbes).toBe(4);

    for (const resolve of [...pending.values()]) {
      resolve();
    }
    await advanceFilterDebounce();
    expect(pending.has('new-0:8085')).toBe(true);

    expect(maxActiveProbes).toBeLessThanOrEqual(4);
    expect(document.body.textContent).not.toContain('old 0');
    document.querySelector('nodel-node-list')?.remove();
  });

  it('cancels hidden background probes without updating rows or starting queued work, then resumes on reveal', async () => {
    const entries = Array.from({ length: 24 }, (_, index) => {
      const id = index + 1;
      const label = String(id).padStart(2, '0');
      return { address: `http://host-${id}:8085/nodes/Node${label}/`, name: `Node ${label}`, host: `host-${id}:8085` };
    });
    const pendingBackground = new Map<string, () => void>();
    const probeCalls: string[] = [];
    const pendingProbeSignals: AbortSignal[] = [];
    let discoveries = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        discoveries += 1;
        return Promise.resolve(new Response(JSON.stringify(entries), { status: 200, headers: { 'Content-Type': 'application/json' } })) as never;
      }

      const host = new URL(url).host;
      const id = Number(host.match(/host-(\d+):8085/)?.[1]);
      probeCalls.push(host);
      if (discoveries === 1 && id > 10) {
        pendingProbeSignals.push(init!.signal!);
        return new Promise<Response>((resolve) => {
          pendingBackground.set(host, () => resolve(new Response('', { status: 200 })));
        }) as never;
      }
      return Promise.resolve(new Response('', { status: 200 })) as never;
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-page><nodel-node-list scope="network" poll-interval="999999" page-size="10"></nodel-node-list></nodel-page>';
    const list = document.querySelector('nodel-node-list')!;
    await waitFor(() => pendingBackground.size === 4);
    expect(probeCalls).toHaveLength(14);

    document.querySelector('nodel-page')?.setAttribute('hidden', '');
    await waitFor(() => pendingProbeSignals.every((signal) => signal.aborted));
    const callsWhileHidden = probeCalls.length;
    const applyRows = vi.spyOn(list as unknown as { applyRows(): void }, 'applyRows');
    for (const resolve of pendingBackground.values()) {
      resolve();
    }
    await flush();
    await flush();

    expect(probeCalls).toHaveLength(callsWhileHidden);
    expect(applyRows).not.toHaveBeenCalled();
    expect(list.querySelector('a.nodel-node-list-item')?.getAttribute('data-reachability')).toBe('reachable');

    document.querySelector('nodel-page')?.removeAttribute('hidden');
    await waitFor(() => discoveries === 2);
    await waitFor(() => probeCalls.length > callsWhileHidden);

    expect(list.textContent).toContain('Node 1');
  }, 15_000);

  it('keeps scheduler slots owned by disconnected abort-insensitive probes until they settle', async () => {
    const oldEntries = Array.from({ length: 4 }, (_, index) => ({
      address: `http://old-${index}:8085/nodes/Old${index}/`, name: `Old ${index}`, host: `old-${index}:8085`
    }));
    const newEntries = Array.from({ length: 4 }, (_, index) => ({
      address: `http://new-${index}:8085/nodes/New${index}/`, name: `New ${index}`, host: `new-${index}:8085`
    }));
    const oldResolvers = new Map<string, () => void>();
    const probeCalls: string[] = [];
    const probeSignals: AbortSignal[] = [];
    let activeProbes = 0;
    let maxActiveProbes = 0;
    let discoveries = 0;
    let resolveReconnectDiscovery!: () => void;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        discoveries += 1;
        if (discoveries === 1) {
          return Promise.resolve(new Response(JSON.stringify(oldEntries), { status: 200, headers: { 'Content-Type': 'application/json' } })) as never;
        }
        return new Promise<Response>((resolve) => {
          resolveReconnectDiscovery = () => resolve(new Response(JSON.stringify(newEntries), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }) as never;
      }

      const host = new URL(url).host;
      probeCalls.push(host);
      probeSignals.push(init!.signal!);
      activeProbes += 1;
      maxActiveProbes = Math.max(maxActiveProbes, activeProbes);
      if (host.startsWith('old-')) {
        return new Promise<Response>((resolve) => {
          oldResolvers.set(host, () => {
            activeProbes -= 1;
            resolve(new Response('', { status: 200 }));
          });
        }) as never;
      }
      activeProbes -= 1;
      return Promise.resolve(new Response('', { status: 200 })) as never;
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999" page-size="10"></nodel-node-list>';
    const list = document.querySelector('nodel-node-list')!;
    await waitFor(() => oldResolvers.size === 4);
    list.remove();
    await waitFor(() => probeSignals.every((signal) => signal.aborted));

    document.body.append(list);
    await waitFor(() => discoveries === 2);
    expect(probeCalls).toEqual(['old-0:8085', 'old-1:8085', 'old-2:8085', 'old-3:8085']);

    resolveReconnectDiscovery();
    await waitFor(() => list.textContent?.includes('New 0') === true);
    expect(probeCalls).toHaveLength(4);

    for (const resolve of oldResolvers.values()) {
      resolve();
    }
    await waitFor(() => probeCalls.some((host) => host === 'new-0:8085'));

    expect(maxActiveProbes).toBeLessThanOrEqual(4);
    expect(list.textContent).toContain('New 0');
    expect(list.textContent).not.toContain('Old 0');
  });

  it('cancels reachability work for page, scope, and disconnect changes', async () => {
    let resolveProbe!: () => void;
    let probeSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        return Promise.resolve(new Response(JSON.stringify([
          { address: 'http://stale:8085/nodes/Stale/', name: 'Stale', host: 'stale:8085' }
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } })) as never;
      }
      if (url === '/REST') {
        return Promise.resolve(new Response(JSON.stringify({ nodes: { current: { name: 'Current' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })) as never;
      }
      probeSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveProbe = () => resolve(new Response('', { status: 200 }));
      }) as never;
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999"></nodel-node-list>';
    const list = document.querySelector('nodel-node-list')!;
    await waitFor(() => probeSignal !== undefined);

    const pageSize = list.querySelector<HTMLSelectElement>('.nodel-node-list-show')!;
    pageSize.value = '50';
    pageSize.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => probeSignal?.aborted === true);

    list.setAttribute('scope', 'local');
    await waitFor(() => list.textContent?.includes('Current') === true);
    expect((list as unknown as { state: { localHost: string } }).state.localHost).toBe(` on ${window.location.host}`);
    expect(list.querySelector('.nodel-node-list-total')?.textContent?.trim()).toBe(`1 node on ${window.location.host}`);
    resolveProbe();
    await flush();
    await flush();
    expect(list.textContent).toContain('Current');
    expect(list.textContent).not.toContain('Stale');

    list.setAttribute('scope', 'network');
    await waitFor(() => probeSignal?.aborted === false);
    await waitFor(() => list.querySelector('.nodel-node-list-total')?.textContent?.trim() === '1 node');
    await waitFor(() => list.querySelector('.nodel-node-list-host')?.textContent === 'stale:8085');
    list.remove();
    expect(probeSignal?.aborted).toBe(true);
  });

  it('prefills the network filter from the first configured query value without overwriting later edits', async () => {
    window.history.replaceState(undefined, '', '/nodes.html?filter=Display%20%C3%9Cnit&filter=Ignored#Network');
    const filters: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        filters.push(JSON.parse(String(init?.body)).filter);
        return new Response(JSON.stringify([
          { address: 'http://display:8085/nodes/DisplayUnit/', name: 'Display Ünit', host: 'display:8085' }
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }
      if (url === 'http://display:8085/REST') {
        return new Response('', { status: 200 }) as never;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-node-list scope="network" query-param="filter" poll-interval="999999"></nodel-node-list>';
    await waitFor(() => filters.length === 1);
    const filter = document.querySelector<HTMLInputElement>('.nodel-node-list-filter')!;
    expect(filter.value).toBe('Display Ünit');
    expect(filters[0]).toBe('Display Ünit');

    filter.value = 'Manual edit';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('nodel-node-list')?.setAttribute('page-size', '10');
    await advanceFilterDebounce();
    expect(filters).toContain('Manual edit');

    expect(filter.value).toBe('Manual edit');
    expect(filters).not.toContain('Ignored');
  });

  it('treats an empty configured query value as an empty filter', async () => {
    window.history.replaceState(undefined, '', '/nodes.html?filter=#Network');
    let filter = 'not called';
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/REST/nodeURLs') {
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }
      filter = JSON.parse(String(init?.body)).filter;
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
    }) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="network" query-param="filter" poll-interval="999999"></nodel-node-list>';
    await waitFor(() => filter !== 'not called');

    expect(filter).toBe('');
    expect(document.querySelector<HTMLInputElement>('.nodel-node-list-filter')?.value).toBe('');
  });

  it('renders a bounded error instead of an unsafe discovered link', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/REST/nodeURLs') {
        return new Response(JSON.stringify([{ node: 'Unsafe', address: 'javascript:alert(1)' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }) as never;
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="network" poll-interval="999999"></nodel-node-list>';
    await waitFor(() => Boolean(document.querySelector('nodel-node-list .nodel-alert-danger')));

    expect(document.querySelectorAll('nodel-node-list a')).toHaveLength(0);
    expect(document.querySelector('nodel-node-list .nodel-alert-danger')?.textContent).toContain('POST /REST/nodeURLs returned invalid data');
    expect(document.querySelector('nodel-node-list .nodel-alert-danger')?.getAttribute('role')).toBe('alert');
    expect(document.body.textContent).not.toContain('javascript:');
  });

  it('renders a hostile backend error as text without injected elements or handlers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => (
      new Response(JSON.stringify({ nodes: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }) as never
    )) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999"></nodel-node-list>';
    const list = document.querySelector('nodel-node-list')! as unknown as {
      setError: (error: string) => void;
    };
    await waitFor(() => document.querySelector('.nodel-node-list-empty') !== null);

    const hostileError = 'x"><img src=x onerror=alert(1)>';
    list.setError(hostileError);
    await waitFor(() => document.querySelector('.nodel-alert-danger')?.textContent === hostileError);

    const alert = document.querySelector('.nodel-alert-danger')!;
    expect(alert.textContent).toBe(hostileError);
    expect(alert.querySelectorAll('img')).toHaveLength(0);
    expect(alert.outerHTML).not.toContain('<img');
    expect(alert.querySelectorAll('[onerror]')).toHaveLength(0);
    expect((alert as HTMLElement & { onerror?: unknown }).onerror).toBeNull();
  });

  it('relinks and resumes filtering when the same node list reconnects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      nodes: {
        alpha: { name: 'Alpha Node' },
        beta: { name: 'Beta Node' }
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch);
    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999"></nodel-node-list>';
    const list = document.querySelector('nodel-node-list')!;
    await waitFor(() => list.querySelectorAll('.nodel-node-list-item').length === 2);

    list.remove();
    document.body.append(list);
    await waitFor(() => list.querySelectorAll('.nodel-node-list-item').length === 2);
    const filter = list.querySelector<HTMLInputElement>('.nodel-node-list-filter')!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    filter.value = 'Beta';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await advanceFilterDebounce();
    expect(list.querySelectorAll('.nodel-node-list-item')).toHaveLength(1);

    expect(list.textContent).toContain('Beta Node');
    expect(list.textContent).not.toContain('Alpha Node');
  });

  it('does not create a source when disconnected before initialization', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const list = document.createElement('nodel-node-list');
    list.setAttribute('scope', 'local');
    document.body.append(list);
    list.remove();
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads more rows only after clicking the separate pagination action', async () => {
    const nodes = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [`node-${index}`, { name: `Node ${index}` }])
    );
    vi.stubGlobal('fetch', vi.fn(async () => (
      new Response(JSON.stringify({ nodes }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }) as never
    )) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999" page-size="10"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await waitFor(() => document.querySelectorAll('nodel-node-list .nodel-node-list-items > li').length === 10);

    const collection = document.querySelector('nodel-node-list .nodel-node-list-items');
    const loadMore = document.querySelector<HTMLButtonElement>('.nodel-node-list-more');
    expect(loadMore).not.toBeNull();
    expect(collection?.contains(loadMore)).toBe(false);
    loadMore!.click();
    await waitFor(() => document.querySelectorAll('nodel-node-list .nodel-node-list-items > li').length === 11, { attempts: 30, intervalMs: 20 });
    expect(document.querySelector('.nodel-node-list-more')).toBeNull();
  });

  it('caps retained node-list rows before pagination', async () => {
    const nodes = Object.fromEntries(
      Array.from({ length: 1200 }, (_, index) => [`node-${index}`, { name: `Node ${String(index).padStart(4, '0')}` }])
    );
    vi.stubGlobal('fetch', vi.fn(async () => (
      new Response(JSON.stringify({ nodes }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      }) as never
    )) as unknown as typeof fetch);

    document.body.innerHTML = '<nodel-node-list scope="local" poll-interval="999999" page-size="10"></nodel-node-list>';
    await customElements.whenDefined('nodel-node-list');
    await waitFor(() => document.querySelectorAll('nodel-node-list .nodel-node-list-items > li').length === 10);

    expect(document.querySelectorAll('nodel-node-list .nodel-node-list-items > li')).toHaveLength(10);
    expect(document.querySelector('.nodel-node-list-total')?.textContent).toContain('1000 nodes');
    expect(document.querySelector('.nodel-node-list-more')).not.toBeNull();
  });

  it('pauses local polling while hidden and resumes when visible', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/REST') {
        return new Response(JSON.stringify({
          nodes: {
            alpha: { name: 'Alpha Node' }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-page hidden><nodel-node-list scope="local" poll-interval="999999"></nodel-node-list></nodel-page>';
    await customElements.whenDefined('nodel-node-list');
    await flush();
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();

    document.querySelector('nodel-page')?.removeAttribute('hidden');

    await waitFor(() => (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls.length > 0, { attempts: 20, intervalMs: 25 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('Alpha Node');
  });

  it('does not poll the network list while hidden', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/REST/nodeURLs') {
        return new Response(JSON.stringify([
          { address: 'http://alpha:8085/nodes/Alpha/', name: 'Alpha', host: 'alpha:8085' }
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } }) as never;
      }

      if (url === '//alpha:8085/REST') {
        return new Response('', { status: 200 }) as never;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    document.body.innerHTML = '<nodel-page hidden><nodel-node-list scope="network" poll-interval="999999"></nodel-node-list></nodel-page>';
    await customElements.whenDefined('nodel-node-list');
    await flush();
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();

    document.querySelector('nodel-page')?.removeAttribute('hidden');

    await waitFor(
      () => document.querySelectorAll('nodel-node-list a.nodel-node-list-item').length === 1,
      { attempts: 20, intervalMs: 25 }
    );

    expect(fetchMock).toHaveBeenCalledWith('/REST/nodeURLs', expect.anything());
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://alpha:8085/REST'), expect.anything());
    expect(document.body.textContent).toContain('Alpha');
  });
});

import { checkHostReachable } from '../src/api/node-discovery';
import { probeHostReachable } from '../src/api/host-reachability';

describe('node discovery reachability', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps an abort-insensitive probe as cancellation rather than unreachable', async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    })) as unknown as typeof fetch);
    const controller = new AbortController();
    const result = checkHostReachable('remote:8085', 3000, controller.signal);

    controller.abort();
    resolveFetch(new Response('', { status: 503 }));

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('marks completed transport failures as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network failed')) as unknown as typeof fetch);

    await expect(checkHostReachable('remote:8085')).resolves.toEqual({ host: 'remote:8085', reachable: false });
  });

  it('probes a canonical unscoped IPv6 REST URL through a native URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkHostReachable('::1:8085')).resolves.toEqual({ host: '::1:8085', reachable: true });
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://[::1]:8085/REST'), expect.any(Object));
  });

  it('does not fetch scoped IPv6 hosts that the native URL parser rejects', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkHostReachable('fe80::1%EtherNet0:8085')).resolves.toEqual({ host: 'fe80::1%EtherNet0:8085', reachable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the candidate scheme and origin when constructing a probe URL', async () => {
    const request = vi.fn().mockResolvedValue(new Response('', { status: 200 }));

    await expect(probeHostReachable('remote.example:8443', {
      baseUrl: 'https://remote.example:8443/nodes/example/',
      pageOrigin: 'http://localhost:5173',
      timeoutMs: 1250,
      request
    })).resolves.toBe(true);

    expect(request).toHaveBeenCalledWith(
      new URL('https://remote.example:8443/REST'),
      expect.objectContaining({
        mode: 'no-cors',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer'
      }),
      1250
    );
  });

  it('rejects a supplied host whose origin differs from its candidate URL', async () => {
    const request = vi.fn().mockResolvedValue(new Response('', { status: 200 }));

    await expect(probeHostReachable('remote.example:9444', {
      baseUrl: 'https://remote.example:9443/nodes/example/',
      request
    })).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('classifies opaque responses as reachable and readable failures as unreachable', async () => {
    const opaqueRequest = vi.fn().mockResolvedValue({ ok: false, type: 'opaque' });
    const failedRequest = vi.fn().mockResolvedValue(new Response('', { status: 503 }));

    await expect(probeHostReachable('remote.example:8085', { request: opaqueRequest })).resolves.toBe(true);
    await expect(probeHostReachable('remote.example:8085', { request: failedRequest })).resolves.toBe(false);
  });

  it('passes cancellation through the injected request executor', async () => {
    const controller = new AbortController();
    const request = vi.fn((_input: RequestInfo | URL, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const result = probeHostReachable('remote.example:8085', { signal: controller.signal, request });

    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(request.mock.calls[0]?.[1].signal).toBe(controller.signal);
  });

  it('does not start an injected request when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();

    await expect(probeHostReachable('remote.example:8085', { signal: controller.signal, request }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves the Network wrapper request options', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkHostReachable('remote.example:8085')).resolves.toEqual({ host: 'remote.example:8085', reachable: true });
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://remote.example:8085/REST'), {
      mode: 'no-cors',
      signal: expect.any(AbortSignal)
    });
  });

  it('rejects unsafe hosts without invoking the request executor', async () => {
    const request = vi.fn();

    await expect(probeHostReachable('https://user:secret@example.test', { request })).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});

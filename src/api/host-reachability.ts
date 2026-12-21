import { isAbortError } from '../utils/errors';
import { safeHostRestUrl } from '../utils/urls';
import { fetchWithDeadline } from './request';

export type ReachabilityRequestExecutor = (
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number
) => Promise<Response>;

export interface HostReachabilityOptions {
  /** URL whose scheme is used to construct the candidate host's REST URL. */
  baseUrl?: string | URL;
  timeoutMs?: number;
  signal?: AbortSignal;
  request?: ReachabilityRequestExecutor;
  pageOrigin?: string;
  /** Keep Network's legacy fetch options when called through its wrapper. */
  safeRequestDefaults?: boolean;
}

/** Probe a host's REST endpoint without asserting that it is a readable node. */
export async function probeHostReachable(host: string, options: HostReachabilityOptions = {}): Promise<boolean> {
  const baseUrl = options.baseUrl ?? window.location.href;
  const pageOrigin = options.pageOrigin ?? window.location.origin;
  const signal = options.signal;
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The reachability probe was aborted', 'AbortError');
  }
  const restUrl = safeHostRestUrl(host, baseUrl);
  if (!restUrl || (options.baseUrl !== undefined && restUrl.origin !== new URL(baseUrl).origin)) {
    return false;
  }

  const request = options.request ?? fetchWithDeadline;
  try {
    const response = await request(restUrl, {
      ...(signal ? { signal } : {}),
      mode: restUrl.origin === pageOrigin ? 'cors' : 'no-cors',
      ...(options.safeRequestDefaults === false ? {} : {
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer'
      })
    }, options.timeoutMs ?? 3000);
    if (signal?.aborted) {
      throw new DOMException('The reachability probe was aborted', 'AbortError');
    }
    return response.ok || response.type === 'opaque';
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      throw error;
    }
    return false;
  }
}

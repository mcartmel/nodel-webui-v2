import { decodeNodeUrls } from './codecs/nodel-codecs';
import { postJson } from './http-transport';
import { probeHostReachable } from './host-reachability';
import type { NodelNodeUrlEntry } from './nodel-types';

interface NodelReachabilityResult {
  host: string;
  reachable: boolean;
}

export async function searchNodeUrls(filter: string, init?: RequestInit): Promise<NodelNodeUrlEntry[]> {
  return decodeNodeUrls(await postJson('/REST/nodeURLs', { filter }, init), 'POST /REST/nodeURLs');
}

export async function getNodeUrlsForNode(name: string, init?: RequestInit): Promise<NodelNodeUrlEntry[]> {
  return decodeNodeUrls(await postJson('/REST/nodeURLsForNode', { name }, init), 'POST /REST/nodeURLsForNode');
}

export async function checkHostReachable(host: string, timeoutMs = 3000, signal?: AbortSignal): Promise<NodelReachabilityResult> {
  return { host, reachable: await probeHostReachable(host, {
    timeoutMs,
    safeRequestDefaults: false,
    ...(signal ? { signal } : {})
  }) };
}

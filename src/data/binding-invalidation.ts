import { getNodePathName, isUsableNodeName, reduceNodeNameForPath } from '../utils/node-name';

const channelName = 'nodel-binding-invalidation-v1';
const localEventName = 'nodel-local-binding-invalidation-v1';
// Nodel's local inventory is /REST and its local nodes are under /nodes/.
// The origin is supplied by the browser, not by the message.
const runtimeScope = 'nodel-root';
const maxNameLength = 1024;
const maxMessageLength = 2048;
const maxSeenIds = 256;

interface BindingInvalidation {
  version: 1;
  scope: typeof runtimeScope;
  id: string;
  name: string;
}

function normalizedOwner(name: string) {
  return name.length <= maxNameLength && isUsableNodeName(name) ? reduceNodeNameForPath(name) : null;
}

function localOrigin(win: Window) {
  return /^https?:$/.test(win.location.protocol) && win.origin === win.location.origin ? win.location.origin : null;
}

function decodeInvalidation(value: unknown): BindingInvalidation | null {
  if (typeof value !== 'string' || value.length > maxMessageLength) return null;
  try {
    const message = JSON.parse(value) as Partial<BindingInvalidation> | null;
    return message && typeof message === 'object' && Object.keys(message).length === 4
      && message.version === 1 && message.scope === runtimeScope
      && typeof message.id === 'string' && /^[a-f0-9]{32}$/.test(message.id)
      && typeof message.name === 'string' && normalizedOwner(message.name) === message.name
      ? message as BindingInvalidation : null;
  } catch {
    return null;
  }
}

function openChannel(win: Window): BroadcastChannel | undefined {
  try {
    const Channel = (win as Window & typeof globalThis).BroadcastChannel;
    return Channel ? new Channel(channelName) : undefined;
  } catch {
    return undefined;
  }
}

/** Hints only. Resolve names against current, unambiguous local inventory before queuing any read. */
export function subscribeBindingInvalidations(win: Window, receive: (name: string) => void): () => void {
  const origin = localOrigin(win);
  if (!origin) return () => {};

  const seen = new Set<string>();
  const accept = (value: unknown) => {
    const message = decodeInvalidation(value);
    if (!message || seen.has(message.id)) return;
    if (seen.size >= maxSeenIds) {
      const oldest = seen.values().next();
      if (!oldest.done) seen.delete(oldest.value);
    }
    seen.add(message.id);
    receive(message.name);
  };
  const fromDocument = (event: Event) => {
    if (event.eventPhase === Event.AT_TARGET) accept((event as CustomEvent<unknown>).detail);
  };
  const fromChannel = (event: MessageEvent<unknown>) => {
    if (event.origin === origin) accept(event.data);
  };
  win.addEventListener(localEventName, fromDocument);
  const channel = openChannel(win);
  channel?.addEventListener('message', fromChannel);
  return () => {
    win.removeEventListener(localEventName, fromDocument);
    channel?.removeEventListener('message', fromChannel);
    channel?.close();
    seen.clear();
  };
}

function localSaveContext(win: Window) {
  const origin = localOrigin(win);
  if (!origin) return null;
  // NodelHostHTTPD matches the route prefix case-insensitively. Normalize it
  // only for getNodePathName; keep the actual path for the save-base check.
  const route = /^\/nodes\/([^/]+)\//i.exec(win.location.pathname);
  if (!route?.[1]) return null;
  const [nodeBase, segment] = route;
  const decodedName = getNodePathName(`/nodes/${segment}/`);
  if (!decodedName || /[\\/?#%]/.test(decodedName)) return null;
  const name = normalizedOwner(decodedName);
  if (!name) return null;

  try {
    const base = new URL(win.document.baseURI);
    // Use the same relative endpoint as saveNodeRemoteBindings. A <base> may
    // point to a different node or runtime even when location looks local.
    const endpoint = new URL('REST/remote/save', base);
    if (base.origin !== origin || base.username || base.password || endpoint.pathname !== `${nodeBase}REST/remote/save`) return null;
    return { name, href: endpoint.href };
  } catch {
    return null;
  }
}

/** Capture before starting the save; invoke at most once after confirmed, current success. */
export function captureBindingInvalidation(win: Window): (() => void) | null {
  const context = localSaveContext(win);
  if (!context) return null;

  let published = false;
  return () => {
    if (published || localSaveContext(win)?.href !== context.href) return;
    published = true;
    try {
      // Also available on HTTP Nodel hosts; the ID is for deduplication, not authentication.
      const bytes = win.crypto.getRandomValues(new Uint8Array(16));
      const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      const message = JSON.stringify({ version: 1, scope: runtimeScope, id, name: context.name } satisfies BindingInvalidation);
      const Event = (win as Window & typeof globalThis).CustomEvent;
      win.dispatchEvent(new Event(localEventName, { detail: message }));

      const channel = openChannel(win);
      try {
        channel?.postMessage(message);
      } finally {
        channel?.close();
      }
    } catch {
      // Notification is best-effort and must not affect the confirmed save.
    }
  };
}

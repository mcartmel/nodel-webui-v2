// Run with `node test/konva-node-presence.browser.mjs` (isolated local origin, no Nodel runtime).
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture imports Vite-served TypeScript dynamically */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
const pathname = '/presence-fixture';
const key = 'simple:node';
const other = 'simple:other';
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const unexpected = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === pathname) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Presence fixture</title>' });
    if (url.origin === origin && url.pathname.startsWith('/src/')) return route.continue();
    unexpected.push(url.href);
    return route.abort();
  });
  const makeTab = async () => {
    const page = await context.newPage();
    await page.goto(`${origin}${pathname}`);
    await page.evaluate(async () => {
      const { NodePresence } = await import('/src/experiments/konva-canvas/node-presence.ts');
      const { openRememberedPresenceStore } = await import('/src/experiments/konva-canvas/remembered-presence-store.ts');
      window.store = openRememberedPresenceStore(window, location.pathname);
      window.NodePresence = NodePresence;
      window.events = [];
      window.presence = new NodePresence(window, location.pathname, true, keys => window.events.push([...keys]));
    });
    return page;
  };

  const a = await makeTab();
  const b = await makeTab();
  const start = Date.now() - 10_000;
  await Promise.all([
    a.evaluate(([key, at]) => window.presence.confirm(key, 'local', at), [key, start]),
    b.evaluate(([other, at]) => window.presence.confirm(other, 'http', at), [other, start])
  ]);
  await a.waitForFunction(async () => (await window.store.read()).size === 2);
  await b.evaluate(([key, start]) => window.store.checkpoint(new Map([[key, { source: 'http', lastConfirmedAt: start - 1 }]]), () => true), [key, start]);
  assert.deepEqual(await a.evaluate(async key => (await window.store.read()).get(key), key), { source: 'local', lastConfirmedAt: start });

  const reload = await makeTab();
  assert.deepEqual(await reload.evaluate(() => window.events), []); // No saved-only key notifications.
  await reload.waitForFunction(key => window.presence.get(key)?.source === 'local', key);
  assert.deepEqual(await reload.evaluate(([key, at]) => {
    window.presence.miss(key, 'local', at + 1);
    const one = window.presence.get(key)?.presence;
    window.presence.miss(key, 'local', at + 2);
    return [one, window.presence.get(key)?.presence];
  }, [key, start]), ['missing', 'lost']);
  const fresh = await makeTab();
  await fresh.waitForFunction(key => window.presence.get(key)?.source === 'local', key);
  assert.deepEqual(await fresh.evaluate(key => window.presence.get(key), key), { source: 'local', lastConfirmedAt: start });
  assert.deepEqual(await fresh.evaluate(async key => {
    const afterRestore = window.presence;
    afterRestore.unresolved(key);
    const late = afterRestore.get(key);
    let restored;
    const ready = new Promise(resolve => { restored = resolve; });
    const beforeRestore = new window.NodePresence(window, location.pathname, true, () => {
      const state = beforeRestore.get(key);
      if (state?.source) restored(state);
    });
    beforeRestore.unresolved(key);
    const provisional = beforeRestore.get(key);
    const early = await ready;
    beforeRestore.dispose();
    return { provisional, early, late };
  }, key), {
    provisional: { presence: 'unresolved' },
    early: { source: 'local', lastConfirmedAt: start },
    late: { source: 'local', lastConfirmedAt: start }
  });
  // A session confirmation made before the asynchronous restore wins, even
  // if the disk row carries a later clock timestamp (e.g. from another tab).
  assert.deepEqual(await fresh.evaluate(async ([key, start]) => {
    const view = new window.NodePresence(window, location.pathname, true, () => {});
    view.confirm(key, 'http', start - 1);
    await window.store.read();
    const state = view.get(key);
    view.dispose();
    return state;
  }, [key, start]), { source: 'http', lastConfirmedAt: start - 1 });

  // The second timestamp is coalesced. A quota failure while attempting a
  // source update must still leave the old durable positive intact.
  await a.evaluate(([key, start]) => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Preserve the prototype method; the wrapper below supplies its receiver.
    const put = IDBObjectStore.prototype.put;
    window.failedWrites = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'scopes') { window.failedWrites++; throw new DOMException('Injected test quota', 'QuotaExceededError'); }
      return put.apply(this, args);
    };
    window.restorePut = () => { IDBObjectStore.prototype.put = put; };
    window.presence.confirm(key, 'local', start + 3);
  }, [key, start]);
  assert.equal(await a.evaluate(() => window.failedWrites), 0);
  assert.deepEqual(await a.evaluate(async key => (await window.store.read()).get(key), key), { source: 'local', lastConfirmedAt: start });
  await a.evaluate(([key, start]) => window.presence.confirm(key, 'http', start + 4), [key, start]);
  await a.waitForFunction(() => window.failedWrites === 1);
  assert.deepEqual(await a.evaluate(key => window.presence.get(key), key), { source: 'http', lastConfirmedAt: start + 4 });
  assert.deepEqual(await a.evaluate(async key => (await window.store.read()).get(key), key), { source: 'local', lastConfirmedAt: start });
  await a.evaluate(() => window.restorePut());

  await a.evaluate(key => { window.presence.forget(key); window.presence.dispose(); }, key);
  await b.waitForFunction(async key => !(await window.store.read()).has(key), key);
  const newcomer = 'simple:newcomer';
  assert.deepEqual(await b.evaluate(async ([key, other, newcomer, start]) => {
    // Both unrelated observations were already pending when the other tab
    // forgot `key`. Neither the new row nor the timestamp update is a replay
    // of that key's deleted history.
    const pending = { source: 'http', lastConfirmedAt: start + 5 };
    const saved = await window.store.checkpoint(new Map([[key, pending], [other, pending], [newcomer, pending]]), () => true);
    return [...saved];
  }, [key, other, newcomer, start]), [
    [other, { source: 'http', lastConfirmedAt: start + 5 }],
    [newcomer, { source: 'http', lastConfirmedAt: start + 5 }]
  ]);
  await b.evaluate(() => window.presence.clear());
  await reload.waitForFunction(async () => (await window.store.read()).size === 0);
  assert.equal(await b.evaluate(other => {
    window.presence.confirm(other, 'http', Date.now());
    return window.presence.get(other)?.source;
  }, other), 'http');
  await reload.evaluate(([other, start]) => window.store.checkpoint(new Map([[other, { source: 'local', lastConfirmedAt: start + 5 }]]), () => true), [other, start]);
  assert.deepEqual(await reload.evaluate(async () => [...(await window.store.read()).keys()]), []);

  assert.deepEqual(await fresh.evaluate(async ([key, other]) => {
    const { openRememberedPresenceStore } = await import('/src/experiments/konva-canvas/remembered-presence-store.ts');
    const store = openRememberedPresenceStore(window, '/presence-expired-fence');
    const realNow = Date.now;
    const at = realNow();
    const record = (key, lastConfirmedAt) => new Map([[key, { source: 'http', lastConfirmedAt }]]);
    try {
      Date.now = () => at;
      await store.checkpoint(record(other, at - 1), () => true);
      await store.remove(at, key); // The forgotten key didn't have a saved row yet.
      const freshBeforeExpiry = await store.checkpoint(record(key, at), () => true);
      Date.now = () => at + 5 * 60_000 + 1;
      const expired = await store.checkpoint(record(key, at), () => true);
      Date.now = () => at + 1; // A clock correction must not reopen an expired fence.
      const afterCorrection = await store.checkpoint(record(key, at), () => true);
      const rediscovered = await store.checkpoint(record(key, at + 1), () => true);
      return [freshBeforeExpiry.has(key), expired.has(key), afterCorrection.has(key), expired.get(other)?.lastConfirmedAt === at - 1,
        rediscovered.get(key)?.lastConfirmedAt === at + 1];
    } finally { Date.now = realNow; }
  }, [key, other]), [false, false, false, true, true]);

  await fresh.evaluate(async ([key, start]) => {
    const { RememberedMapStore } = await import('/src/experiments/konva-canvas/remembered-map-store.ts');
    const { createIndexedDbRememberedAdapter } = await import('/src/experiments/konva-canvas/remembered-map-adapter.ts');
    const store = new RememberedMapStore({ pathname: location.pathname, source: 'real' }, createIndexedDbRememberedAdapter());
    const { revision } = await store.read();
    const result = await store.commit(revision, { cards: new Map([[key, { key, name: 'Node', lastSeenAt: start }]]) });
    if (result.status !== 'committed') throw new Error('Legacy card fixture was not committed');
    window.legacy = store;
  }, [key, start]);
  const oldMap = await makeTab();
  await oldMap.evaluate(() => window.store.read());
  assert.equal(await oldMap.evaluate(key => window.presence.get(key), key), undefined);
  assert.deepEqual(await fresh.evaluate(async () => (await window.legacy.read()).observations.cards), [{ key, name: 'Node', lastSeenAt: start }]);
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server.close();
}

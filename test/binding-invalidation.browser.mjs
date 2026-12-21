// Run with `node test/binding-invalidation.browser.mjs`. Vite serves source on loopback; all Nodel requests are mocked.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture imports TS modules at runtime */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ mode: 'public', cacheDir: '/tmp/kilo/binding-invalidation-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.routeWebSocket('**/*', ws => ws.close());
  const owner = 'FrontRoom';
  const nodePath = `/nodes/${owner}/`;
  const publisherPath = `/Nodes/${owner}/`;
  const fixturePath = '/binding-invalidation-fixture';
  const otherOrigin = 'http://another-runtime.invalid';
  const outsideRequests = [];
  let failSave = false;
  let values = { actions: { SetLevel: { node: 'RemoteTarget', action: 'Dim' } } };
  const refreshes = [];
  const saves = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === otherOrigin && url.pathname === fixturePath) {
      return route.fulfill({ contentType: 'text/html', body: '<title>Different origin fixture</title>' });
    }
    if (url.origin !== origin) {
      outsideRequests.push(url.href);
      return route.abort();
    }
    if (url.pathname === publisherPath) {
      return route.fulfill({ response: await route.fetch({ url: `${origin}/nodel.html` }) });
    }
    if (url.pathname === fixturePath) return route.fulfill({ contentType: 'text/html', body: '<title>Mock subscriber</title>' });
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { [owner]: {} } } });
    if (url.pathname.startsWith('/REST/nodeURLs')) return route.fulfill({ json: [] });
    if (url.pathname === `${publisherPath}REST/remote/schema`) return route.fulfill({ json: {
      type: 'object', properties: { actions: { type: 'object', properties: { SetLevel: { type: 'object' } } } }
    } });
    if (url.pathname === `${publisherPath}REST/remote/save`) {
      assert.equal(request.method(), 'POST');
      saves.push(request.postDataJSON());
      if (failSave) return route.fulfill({ status: 500, body: 'Fixture save failed' });
      values = saves.at(-1);
      return route.fulfill({ json: {} });
    }
    if (url.pathname === `${nodePath}REST/remote` || url.pathname === `${publisherPath}REST/remote`) {
      if (request.headers()['x-fixture-refresh'] === 'yes') refreshes.push(values);
      return route.fulfill({ json: values });
    }
    if (url.pathname.endsWith('/REST/')) return route.fulfill({ json: { name: owner } });
    if (url.pathname.endsWith('/REST/hasRestarted')) return route.fulfill({ json: { timestamp: '2026-01-01T00:00:00Z' } });
    if (/\/REST(?:\/|$)/.test(url.pathname)) return route.fulfill({ json: {} });
    return route.continue();
  });

  const publisher = await context.newPage();
  const subscriber = await context.newPage();
  const failures = [];
  for (const page of [publisher, subscriber]) {
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => failures.push(error.message));
  }
  await publisher.goto(`${origin}${publisherPath}`);
  await publisher.getByRole('button', { name: 'Config', exact: true }).click();
  const inputs = publisher.locator('[data-bindings-target]');
  await expect(inputs).toHaveCount(1);
  const target = inputs.first();
  await expect(target).toBeVisible();

  await publisher.evaluate(async () => {
    const { subscribeBindingInvalidations } = await import('/src/data/binding-invalidation.ts');
    window.localInvalidations = [];
    window.savedEvents = [];
    subscribeBindingInvalidations(window, name => window.localInvalidations.push(name));
    document.addEventListener('nodel-bindings-saved', event => window.savedEvents.push(event.detail));
  });

  await subscriber.goto(`${origin}${fixturePath}`);
  await subscriber.evaluate(async () => {
    const { subscribeBindingInvalidations } = await import('/src/data/binding-invalidation.ts');
    const { nodes } = await (await fetch('/REST')).json();
    // This test double demonstrates the required consumer boundary, not the topology scheduler.
    const routes = new Map(Object.keys(nodes).map(name => [name, `/nodes/${name}/REST/remote`]));
    window.remoteInvalidations = [];
    window.channelMessages = [];
    window.disposeInvalidations = subscribeBindingInvalidations(window, name => {
      window.remoteInvalidations.push(name);
      const route = routes.get(name);
      if (route) void fetch(route, { headers: { 'x-fixture-refresh': 'yes' } });
    });
    const channel = new BroadcastChannel('nodel-binding-invalidation-v1');
    channel.onmessage = event => window.channelMessages.push(event.data);
  });

  const save = async action => {
    await target.fill(action);
    await publisher.locator('[data-bindings-save]').click();
  };
  await save('Bright');
  await expect(publisher.locator('.nodel-toast-message')).toHaveText('Bindings saved');
  await expect.poll(() => refreshes.length).toBe(1);
  assert.deepEqual(refreshes[0], { actions: { SetLevel: { node: 'RemoteTarget', action: 'Bright' } } });
  assert.deepEqual(await publisher.evaluate(() => window.savedEvents), [{ payload: refreshes[0] }]);
  await expect.poll(() => subscriber.evaluate(() => window.channelMessages.length)).toBe(1);
  const firstMessage = await subscriber.evaluate(() => JSON.parse(window.channelMessages[0]));
  assert.deepEqual(Object.keys(firstMessage).sort(), ['id', 'name', 'scope', 'version']);
  assert.equal(firstMessage.name, owner);

  // A real failed save does not produce a local or BroadcastChannel notice.
  failSave = true;
  await save('Failed');
  await expect(publisher.locator('nodel-bindings').getByText('Fixture save failed')).toBeVisible();
  assert.equal(saves.length, 2);

  // Send a duplicate, a wrong scope and an unknown name. The unknown hint is
  // syntactically valid, but the recipient's inventory cannot route it.
  await publisher.evaluate(message => {
    const channel = new BroadcastChannel('nodel-binding-invalidation-v1');
    channel.postMessage(JSON.stringify(message));
    channel.postMessage(JSON.stringify({ ...message, id: 'b'.repeat(32), scope: 'wrong' }));
    channel.postMessage(JSON.stringify({ ...message, id: 'c'.repeat(32), name: 'Unlisted' }));
    channel.close();
  }, firstMessage);
  await expect.poll(() => subscriber.evaluate(() => window.remoteInvalidations)).toEqual([owner, 'Unlisted']);
  await expect.poll(() => publisher.evaluate(() => window.localInvalidations)).toEqual([owner, 'Unlisted']);
  assert.equal(refreshes.length, 1);

  // Put the second tab on a different origin. It cannot publish into the first tab.
  await subscriber.goto(`${otherOrigin}${fixturePath}`);
  await subscriber.evaluate(message => {
    const channel = new BroadcastChannel('nodel-binding-invalidation-v1');
    channel.postMessage(JSON.stringify({ ...message, id: 'd'.repeat(32) }));
    channel.close();
  }, firstMessage);

  // With BroadcastChannel unavailable, the real save and same-document hint still work.
  await publisher.evaluate(() => { window.BroadcastChannel = undefined; });
  failSave = false;
  await save('NoChannel');
  await expect.poll(() => publisher.evaluate(() => window.localInvalidations)).toEqual([owner, 'Unlisted', owner]);
  assert.equal(saves.length, 3);
  assert.deepEqual(outsideRequests, []);
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await server.close();
}

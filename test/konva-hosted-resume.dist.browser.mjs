// Built-dist regression: `npm run build:preview` then `node test/konva-hosted-resume.dist.browser.mjs`.
/* eslint-disable no-console -- Standalone browser verification reports its outcomes directly. */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const address = server.httpServer.address();
assert.ok(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
let browser;
const external = [];
const errors = [];
const ownerReads = [];

try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (/\/REST(?:\/|$)/.test(url.pathname)) {
      if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { TestNode: { name: 'TestNode' } } } });
      if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
      if (url.pathname === '/nodes/TestNode/REST/remote') {
        ownerReads.push(Date.now());
        return route.fulfill({ json: { actions: {}, events: {} } });
      }
      return route.fulfill({ json: {} });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/nodes.html#Topology`);
  const host = page.locator('nodel-topology');
  await expect(host.locator('.canvas-stage')).toBeVisible({ timeout: 15000 });
  await expect.poll(() => ownerReads.length).toBeGreaterThan(0);

  // A save notification is only a hint. While the topology is away it may not
  // restart polling; return must perform a fresh owner read for the accepted name.
  await page.locator('nodel-toolbar [data-nav-page-id="Network"]').click();
  await expect(page.locator('nodel-page[active]')).toHaveAttribute('data-page-id', 'Network');
  const readsAtLeave = ownerReads.length;
  const publisher = await context.newPage();
  await publisher.goto(`${origin}/nodes.html`);
  await publisher.evaluate(() => {
    const channel = new BroadcastChannel('nodel-binding-invalidation-v1');
    channel.postMessage(JSON.stringify({ version: 1, scope: 'nodel-root', id: 'a'.repeat(32), name: 'TestNode' }));
    channel.close();
  });
  await publisher.close();
  await page.waitForTimeout(300);
  assert.equal(ownerReads.length, readsAtLeave, 'accepted save notification does not trigger a background owner read');

  await page.locator('nodel-toolbar [data-nav-page-id="Topology"]').click();
  await expect(page.locator('nodel-page[active]')).toHaveAttribute('data-page-id', 'Topology');
  await expect.poll(() => ownerReads.length, { timeout: 10000 }).toBeGreaterThan(readsAtLeave);
  await expect(host.locator('.canvas-stage')).toHaveCount(1);
  assert.equal(await host.locator('.experiment-shell').count(), 1, 'return retains a single hosted scene');
  assert.deepEqual(external, [], 'no external requests or service workers');
  assert.deepEqual(errors, []);
  console.log(`PASS hosted late-save resume (${ownerReads.length} mocked owner reads, no external requests)`);
  await context.close();
} catch (error) {
  console.error(error);
  if (external.length) console.error('External requests:', external);
  if (errors.length) console.error('Browser failures:', errors);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}

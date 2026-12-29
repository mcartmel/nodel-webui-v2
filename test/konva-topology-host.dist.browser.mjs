// Build first with `npm run build:preview`, then run with Node.
/* eslint-disable no-console -- Standalone browser verification reports its outcomes directly. */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const address = server.httpServer.address();
assert.ok(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
/** @type {import('@playwright/test').Browser | undefined} */
let browser;

try {
  browser = await chromium.launch({ headless: true });

  /**
   * @param {string} name
   * @param {(route: import('@playwright/test').Route, request: number) => Promise<void>} stylesheet
   * @param {(page: import('@playwright/test').Page, styles: URL[]) => Promise<void>} run
   */
  async function scenario(name, stylesheet, run) {
    assert.ok(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    const errors = [];
    const external = [];
    /** @type {string[]} */
    const ownerReads = [];
    /** @type {URL[]} */
    const styles = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        external.push(url.href);
        return route.abort();
      }
      if (/\/topology-map-[^/]+\.css$/.test(url.pathname)) {
        styles.push(url);
        return stylesheet(route, styles.length);
      }
      if (/\/REST(?:\/|$)/.test(url.pathname)) {
        if (url.pathname === '/REST') {
          return route.fulfill({ json: { nodes: { TestNode: { name: 'TestNode' } } } });
        }
        if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
        if (url.pathname.endsWith('/REST/remote')) {
          ownerReads.push(url.pathname);
          return route.fulfill({ json: { actions: {}, events: {} } });
        }
        return route.fulfill({ json: {} });
      }
      return route.continue();
    });
    try {
      const page = await context.newPage();
      page.on('pageerror', error => { errors.push(error.message); });
      await run(page, styles);
      assert.ok(ownerReads.some(path => path.includes('/TestNode/')), `${name}: a mocked real owner was inspected`);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }

  /** @param {import('@playwright/test').Page} page */
  async function renderedBounds(page) {
    const host = page.locator('nodel-topology');
    const stage = host.locator('.canvas-stage');
    await expect(stage).toBeVisible({ timeout: 15000 });
    await expect(stage.locator('.konvajs-content canvas').first()).toBeVisible();
    const bounds = await host.evaluate(element => {
      /** @param {Element | null} target */
      const box = target => target?.getBoundingClientRect().height ?? 0;
      return { host: box(element), content: box(element.closest('[data-page-content]')),
        shell: box(element.querySelector('.experiment-shell')), diagram: box(element.querySelector('#diagram')),
        stage: box(element.querySelector('.canvas-stage')) };
    });
    assert.ok(bounds.content > 700 && bounds.host === bounds.content, JSON.stringify(bounds));
    assert.ok(bounds.shell === bounds.host && bounds.stage === bounds.diagram && bounds.stage > 600, JSON.stringify(bounds));
    return bounds;
  }

  /** @type {() => void} */
  let releaseCSS = () => {};
  /** @type {Promise<void>} */
  const cssGate = new Promise(resolve => { releaseCSS = resolve; });
  await scenario('toolbar activation', async route => { await cssGate; return route.continue(); }, async (page, styles) => {
    try {
      await page.goto(`${origin}/nodes.html`);
      await expect(page.locator('nodel-page[active]')).toHaveAttribute('data-page-id', 'Locals');
      assert.equal(styles.length, 0);
      await page.locator('nodel-toolbar [data-nav-page-id="Topology"]').click();
      await expect.poll(() => styles.length).toBe(1);
      const status = page.locator('nodel-topology [data-topology-host-status]');
      await expect(status).toBeVisible();
      await expect(status.getByRole('status')).toHaveText('Loading topology…');
      await expect(status.getByRole('button')).toHaveCount(0);
      await expect(page.locator('nodel-topology .experiment-shell')).toHaveCount(0);
    } finally { releaseCSS(); }
    console.log('PASS toolbar activation:', await renderedBounds(page));
  });

  await scenario('deep link and empty stylesheet recovery', (route, request) => request === 1
    ? route.fulfill({ status: 200, contentType: 'text/css', headers: { 'cache-control': 'public, max-age=3600' }, body: '' })
    : route.continue(), async (page, styles) => {
    await page.goto(`${origin}/nodes.html#Topology`);
    const host = page.locator('nodel-topology');
    await expect(host.getByRole('status')).toContainText('could not be loaded');
    await expect(host.locator('.experiment-shell, .canvas-stage')).toHaveCount(0);
    await expect(page.locator('link[data-topology-stylesheet]')).toHaveCount(0);
    await expect(host.getByRole('button', { name: 'Reload page' })).toBeVisible();
    await host.getByRole('button', { name: 'Retry' }).click();
    const bounds = await renderedBounds(page);
    assert.equal(styles.length, 2);
    assert.equal(styles[1].searchParams.get('topology-style-retry'), '1');
    await expect(page.locator('link[data-topology-stylesheet]')).toHaveCount(1);
    console.log('PASS deep link and empty stylesheet recovery:', bounds);
  });

  await scenario('zero-sized container', route => route.continue(), async (page, styles) => {
    await page.goto(`${origin}/nodes.html`);
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'test-collapse-topology';
      style.textContent = 'nodel-topology { block-size: 0 !important; flex: none !important; }';
      document.head.append(style);
    });
    await page.locator('nodel-toolbar [data-nav-page-id="Topology"]').click();
    const host = page.locator('nodel-topology');
    await expect(host.locator('.experiment-shell')).toHaveCount(1);
    assert.equal(await host.locator('#diagram').evaluate(element => element.getBoundingClientRect().height), 0);
    await expect(host.locator('.canvas-stage')).toHaveCount(0);
    await expect(host.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await page.locator('#test-collapse-topology').evaluate(element => element.remove());
    const bounds = await renderedBounds(page);
    assert.equal(styles.length, 1);
    console.log('PASS zero-sized container waits for resize:', bounds);
  });
} finally {
  await browser?.close();
  await server.close();
}

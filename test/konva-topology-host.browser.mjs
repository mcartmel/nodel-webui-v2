// Isolated host lifecycle probe: `node test/konva-topology-host.browser.mjs`.
/* eslint-disable no-console, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture uses runtime module imports and DOM objects */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
const restRequests = [];
const externalRequests = [];
const konvaModuleRequests = [];
const failures = [];
let remoteRequestCount = 0;
let abortedRemoteRequestCount = 0;
let signalRemoteRequest;
let releaseRemoteResponse;
const remoteRequestStarted = new Promise(resolve => { signalRemoteRequest = resolve; });
const remoteResponseGate = new Promise(resolve => { releaseRemoteResponse = resolve; });
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  context.on('request', request => {
    if (/(?:node_modules\/\.vite\/deps\/konva|\/node_modules\/konva\/|konva(?:\.min)?\.js)/i.test(request.url())) konvaModuleRequests.push(request.url());
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      externalRequests.push(url.href);
      return route.abort();
    }
    if (/\/REST(?:\/|$)/i.test(url.pathname)) {
      restRequests.push({ path: url.pathname, method: route.request().method() });
      if (/\/REST\/remote$/i.test(url.pathname)) {
        remoteRequestCount += 1;
        signalRemoteRequest();
        await remoteResponseGate;
        try {
          return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ actions: {}, events: {} }) });
        } catch { return; } // The host should have aborted this in-flight read on page suspension.
      }
      if (/\/REST$/i.test(url.pathname)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nodes: { 'TestNode': { name: 'TestNode' } } }) });
      }
      if (/\/REST\/nodeURLs$/i.test(url.pathname)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });
  page.on('requestfailed', request => {
    if (/\/REST\/remote$/.test(new URL(request.url()).pathname) && request.failure()?.errorText === 'net::ERR_ABORTED') {
      abortedRemoteRequestCount += 1;
      return;
    }
    if (request.url().startsWith(origin) && !request.url().includes('/@vite/client')) failures.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`);
  });

  // Load the real app components and shared styles, but do not load the standalone preview entry.
  await page.goto(`${origin}/nodes.html`, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    await customElements.whenDefined('nodel-app');
    await customElements.whenDefined('nodel-page');
    const app = document.querySelector('nodel-app');
    if (!app) throw new Error('nodes.html did not mount nodel-app');
    const page = app.querySelector('nodel-page[active]') ?? app.querySelector('nodel-page');
    if (!page) throw new Error('nodes.html did not create a Nodel page');
    const { claimNodelPageActive } = await import('/src/data/visibility-scope.ts');
    page.setAttribute('active', '');
    claimNodelPageActive(page, app);
    page.setAttribute('hidden', '');

    const root = document.createElement('div');
    root.classList.add('host-harness-root');
    root.style.height = '640px';
    page.append(root);

    history.replaceState(null, '', '/topology-canvas.html?source=synthetic&nodes=450');
    localStorage.setItem('nodel.topology-canvas.layout.v1:/topology-canvas.html', 'isolated-existing-page');
    localStorage.setItem('nodel.topology-canvas.layout.v1:/nodes.html', 'do-not-import');
    window.topologyHarness = { app, page, root, claimNodelPageActive };
  });
  await page.waitForFunction(() => Boolean(document.querySelector('.host-harness-root')));
  await page.waitForTimeout(300);
  restRequests.splice(0, restRequests.length); // Exclude the real app shell's own startup reads.

  await page.evaluate(async () => {
    const { root } = window.topologyHarness;
    const host = await import('/src/experiments/konva-canvas/topology-host.ts');
    window.topologyHarness.mount = host.mountTopology(root);
  });
  const localRestBeforeActivation = restRequests.length;
  await page.waitForTimeout(250);
  assert.equal(restRequests.length, localRestBeforeActivation, `inactive mounted host starts no Nodel REST reads: ${JSON.stringify(restRequests)}`);
  assert.equal(await page.locator('.host-harness-root .experiment-shell, link[data-topology-stylesheet]').count(), 0, 'inactive host does not mount markup or style');
  assert.equal(await page.locator('.host-harness-root .konvajs-content, .host-harness-root .canvas-stage').count(), 0, 'inactive mounted host creates no renderer canvas');
  assert.equal(konvaModuleRequests.length, 0, `inactive host does not request Konva modules: ${JSON.stringify(konvaModuleRequests)}`);
  assert.equal(await page.evaluate(() => window.topologyHarness.mount.storagePathname), '/topology-canvas.html', 'host storage scope is its own pathname');

  await page.evaluate(() => {
    const { page, mount } = window.topologyHarness;
    page.removeAttribute('hidden');
    mount.activate();
  });
  try {
    await page.waitForFunction(() => window.topologyHarness.root.querySelector('.canvas-stage'), null, { timeout: 15_000 });
  } catch (error) {
    console.error('Activation diagnostic:', await page.evaluate(() => ({
      stages: window.topologyHarness.root.querySelectorAll('.canvas-stage').length,
      root: window.topologyHarness.root.outerHTML.slice(-2500),
      active: window.topologyHarness.page.hasAttribute('active'),
      inert: window.topologyHarness.root.hasAttribute('inert'),
      location: location.href
    })));
    throw error;
  }
  await page.waitForFunction(() => window.topologyHarness.root.querySelector('.canvas-stage'), null, { timeout: 10_000 });
  await page.waitForFunction(() => window.topologyHarness.root.querySelector('.canvas-stage')?.getAttribute('tabindex') !== null);
  const stage = page.locator('.host-harness-root .canvas-stage');
  await stage.evaluate(element => { element.setAttribute('data-retained-stage', ''); });
  assert.ok(restRequests.some(request => request.path === '/REST'), 'activation starts local inventory discovery');
  assert.ok(restRequests.some(request => /\/REST\/remote$/.test(request.path)), 'activation starts assignment discovery');
  await Promise.race([remoteRequestStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('assignment discovery did not become pending')), 10_000))]);

  const beforeSuspension = restRequests.length;
  // The real Locals tab shares GET /REST with topology. Count the one-shot
  // POST here; the unit harness separately asserts both inventory leases.
  const topologyInventories = () => restRequests.filter(request => request.path === '/REST/nodeURLs' && request.method === 'POST').length;
  const beforeInventories = topologyInventories();
  assert.equal(beforeInventories, 1, 'activation starts one HTTP topology inventory');
  await page.evaluate(() => {
    const { page } = window.topologyHarness;
    page.setAttribute('hidden', '');
  });
  await page.waitForFunction(() => window.topologyHarness.root.hasAttribute('inert'));
  assert.ok(remoteRequestCount > 0, 'suspension interrupted an in-flight assignment discovery request');
  releaseRemoteResponse();
  await page.waitForTimeout(100);
  assert.ok(abortedRemoteRequestCount > 0, 'suspension aborts the pending assignment request');
  await page.waitForTimeout(100);
  const inactiveCount = restRequests.length;
  await page.waitForTimeout(300);
  assert.equal(restRequests.length, inactiveCount, 'inactive host starts no additional REST reads');
  assert.ok(inactiveCount >= beforeSuspension, 'activation issued requests before suspension');
  const pausedStageCount = await page.locator('.host-harness-root .canvas-stage').count();
  await page.keyboard.press('p');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.host-harness-root .canvas-stage').count(), pausedStageCount, 'inactive keyboard input does not create another renderer');
  assert.equal(await page.locator('.host-harness-root #topology-binding-chooser').isVisible(), false, 'inactive shortcuts do not open binding UI');
  assert.equal(pausedStageCount, 1, 'unfinished canvas is retained while discovery is interrupted');
  await expect(stage).toHaveAttribute('data-retained-stage', '');

  // Restore active-page ownership, ensure theme tokens follow the actual document theme, and resume.
  await page.evaluate(() => {
    const { app, page, claimNodelPageActive, root } = window.topologyHarness;
    page.removeAttribute('hidden');
    page.setAttribute('active', '');
    claimNodelPageActive(page, app);
    document.documentElement.dataset.theme = 'dark';
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
  });
  await page.waitForFunction(() => !window.topologyHarness.root.hasAttribute('inert'));
  await page.waitForTimeout(350);
  const activeStageCount = await page.locator('.host-harness-root .canvas-stage').count();
  assert.equal(activeStageCount, 1, 'resume reuses the single renderer');
  await expect(stage).toHaveAttribute('data-retained-stage', '');
  assert.equal(topologyInventories(), beforeInventories, 'resume does not repeat the one-shot topology inventory');
  assert.ok(remoteRequestCount > abortedRemoteRequestCount, 'resume requeues interrupted owner work');
  assert.ok(await page.locator('.host-harness-root .experiment-shell').evaluate(element => getComputedStyle(element).getPropertyValue('--topology-canvas').trim().includes('17 21 27')), 'dark theme token synchronizes to host');

  // A settled host retains its scene and Map key, but not a top-layer shortcut modal.
  const root = page.locator('.host-harness-root');
  await expect(root.locator('[data-fixture-summary]')).toContainText('scheduler settled', { timeout: 15_000 });
  const key = root.getByRole('button', { name: 'Map key' });
  const more = root.getByRole('button', { name: 'More', exact: true });
  const shortcuts = root.getByRole('button', { name: 'Keyboard shortcuts' });
  const modal = root.locator('[data-keyboard-shortcuts-dialog]');
  await key.click();
  await expect(key).toHaveAttribute('aria-expanded', 'true');
  await more.click();
  await shortcuts.click();
  await expect(modal.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.evaluate(() => {
    const { mount, root } = window.topologyHarness;
    root.addEventListener('focusin', () => { root.dataset.suspendedFocus = 'true'; }, { once: true });
    mount.suspend();
    const outside = document.createElement('button');
    outside.id = 'outside-shortcuts-host';
    document.body.append(outside);
    outside.focus();
  });
  const outside = page.locator('#outside-shortcuts-host');
  await expect(modal).not.toHaveAttribute('open', '');
  await expect(outside).toBeFocused();
  await expect(stage).toHaveAttribute('data-retained-stage', '');
  await page.evaluate(() => window.topologyHarness.mount.activate());
  await expect(outside).toBeFocused();
  await expect(root).not.toHaveAttribute('data-suspended-focus', 'true');
  await expect(stage).toHaveAttribute('data-retained-stage', '');
  await expect(key).toHaveAttribute('aria-expanded', 'true');
  await expect(modal).toBeHidden();
  await more.click();
  await shortcuts.click();
  await expect(modal.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(more).toBeFocused();

  // Suspend/dispose twice and remount into the same path: exactly one active renderer and no legacy-path copy.
  await page.evaluate(() => {
    const { root, page, mount } = window.topologyHarness;
    page.setAttribute('hidden', '');
    mount.suspend(); mount.dispose(); mount.dispose();
    window.topologyHarness.mount = undefined;
    if (!root.isConnected) throw new Error('dispose detached host-owned markup');
  });
  await page.evaluate(async () => {
    const { root } = window.topologyHarness;
    const { mountTopology } = await import('/src/experiments/konva-canvas/topology-host.ts');
    window.topologyHarness.mount = mountTopology(root);
    if (!root.hasAttribute('inert')) throw new Error('remounted inactive page did not remain inert');
    window.topologyHarness.page.removeAttribute('hidden');
    window.topologyHarness.mount.activate();
  });
  await page.waitForFunction(() => !window.topologyHarness.root.hasAttribute('inert'));
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.host-harness-root .canvas-stage').count(), 1, 'remount does not leak a renderer or shortcut registration');
  assert.equal(await page.evaluate(() => localStorage.getItem('nodel.topology-canvas.layout.v1:/topology-canvas.html')), 'isolated-existing-page', 'host storage identity remains reversible and isolated');
  assert.equal(await page.evaluate(() => localStorage.getItem('nodel.topology-canvas.layout.v1:/nodes.html')), 'do-not-import', 'host does not overwrite/import the legacy page layout');
  await page.evaluate(() => window.topologyHarness.mount.dispose());

  assert.deepEqual(externalRequests, [], 'all browser requests stay on loopback');
  assert.equal(failures.length, 0, failures.join('\n'));
  console.log(`PASS isolated topology host lifecycle (${restRequests.length} mocked REST requests, no external requests)`);
} catch (error) {
  console.error(error);
  if (failures.length) console.error('Browser failures:', failures);
  if (externalRequests.length) console.error('External requests:', externalRequests);
  process.exitCode = 1;
} finally {
  releaseRemoteResponse();
  await browser?.close();
  await server.close();
}

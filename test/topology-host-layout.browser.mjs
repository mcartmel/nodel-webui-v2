// Real host layout regression: `node test/topology-host-layout.browser.mjs`.
/* eslint-disable no-console, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture uses runtime module imports and DOM objects */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
const external = [];
const failures = [];
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/build.json') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (/\/REST(?:\/|$)/i.test(url.pathname)) {
      if (/\/REST\/nodeURLs$/i.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      if (/\/REST\/remote$/i.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ actions: {}, events: {} }) });
      if (/\/REST$/i.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nodes: { TestNode: { name: 'TestNode' } } }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
  await page.goto(`${origin}/nodes.html`, { waitUntil: 'networkidle' });
  await page.getByText('TestNode', { exact: true }).waitFor({ state: 'visible' });

  const navButton = label => page.locator('nodel-toolbar').getByRole('button', { name: label, exact: true });
  const checkNavigation = async (viewport, phase) => {
    const result = await page.evaluate(() => {
      const toolbar = document.querySelector('nodel-toolbar.topology-nav-toolbar');
      const list = toolbar?.querySelector('.nodel-toolbar-nav-list');
      const buttons = [...(list?.querySelectorAll('button') ?? [])];
      const labels = ['Locals', 'Network', 'Topology', 'Diagnostics'].map(label => buttons.find(button => button.textContent?.trim() === label));
      if (!list || labels.some(label => !label)) throw new Error('Expected all four full navigation labels');
      return {
        scrollWidth: list.scrollWidth,
        clientWidth: list.clientWidth,
        overflowX: getComputedStyle(list).overflowX,
        labels: labels.map(button => {
          const rect = button.getBoundingClientRect();
          return { left: rect.left, right: rect.right, height: rect.height, minHeight: getComputedStyle(button).minHeight };
        }),
      };
    });
    assert.ok(result.scrollWidth <= result.clientWidth + 1, `${phase} ${viewport.name}: navigation does not scroll (${JSON.stringify(result)})`);
    assert.ok(result.labels.every(button => button.left >= -1 && button.right <= viewport.width + 1 && button.height >= 44), `${phase} ${viewport.name}: all labels fit with 44px tap targets (${JSON.stringify(result)})`);
  };
  const activateTab = async (title, viewport, phase) => {
    await navButton(title).click();
    await page.waitForFunction(label => document.querySelector(`nodel-toolbar button[aria-current="page"]`)?.textContent?.trim() === label, title);
    await checkNavigation(viewport, `${phase} ${title}`);
  };

  const preVisitViewports = [
    { width: 390, height: 844, name: 'mobile 390' },
    { width: 320, height: 700, name: 'mobile 320' },
  ];
  for (const viewport of preVisitViewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await checkNavigation(viewport, 'before Topology visit');
    for (const title of ['Locals', 'Network', 'Diagnostics']) await activateTab(title, viewport, 'before Topology visit');
  }
  await activateTab('Topology', preVisitViewports[0], 'first Topology visit');
  await page.waitForSelector('nodel-topology[data-topology-host] .experiment-shell');
  await page.waitForSelector('nodel-topology .canvas-stage');
  await page.waitForFunction(() => /\b1 (?:current )?node\b/i.test(
    document.querySelector('nodel-topology [data-discovery-toggle]')?.getAttribute('aria-label') ?? ''
  ));

  const root = page.locator('nodel-topology .experiment-shell');
  const viewButton = root.locator('[data-view-preferences]');
  const view = root.locator('[data-view-popover]');
  const moreButton = root.locator('[data-more-tools]');
  const more = root.locator('[data-more-popover]');
  const discovery = root.locator('[data-discovery-toggle]');
  const discoveryPanel = root.locator('[data-discovery-panel]');
  const key = root.locator('.canvas-map-key-trigger');
  const keyPanel = root.locator('.canvas-map-key-panel');
  const withinHost = locator => locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const hostRect = element.closest('nodel-topology').getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      rect.left >= Math.max(0, hostRect.left) - 1 && rect.right <= Math.min(innerWidth, hostRect.right) + 1 &&
      rect.top >= Math.max(0, hostRect.top) - 1 && rect.bottom <= Math.min(innerHeight, hostRect.bottom) + 1;
  });
  const hitCenter = locator => locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  const visibleInPanel = locator => locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const panel = element.closest('.view-popover, .canvas-map-key-panel').getBoundingClientRect();
    return rect.top >= panel.top - 1 && rect.bottom <= panel.bottom + 1 && rect.left >= panel.left - 1 && rect.right <= panel.right + 1 &&
      element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  const noOverflow = async name => {
    const dimensions = await page.evaluate(() => ({ viewport: [innerWidth, innerHeight],
      document: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
      position: [scrollX, scrollY] }));
    assert.ok(dimensions.document.every((value, index) => value <= dimensions.viewport[index] + 1) &&
      dimensions.position.every(value => value === 0), `${name}: document stays inside viewport ${JSON.stringify(dimensions)}`);
  };
  const checkScrollport = async (panel, button, name) => {
    await panel.waitFor({ state: 'visible' });
    assert.ok(await withinHost(panel), `${name}: panel stays in visible host`);
    assert.ok(await hitCenter(button), `${name}: trigger still receives pointer input while open`);
    assert.ok(await panel.evaluate(element => element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === 'auto'), `${name}: panel actually scrolls`);
  };
  const checkPopovers = async (name, { scrollView = false, scrollMore = false } = {}) => {
    const wires = root.locator('[data-wire-visibility-choice]:checked');
    const before = await wires.inputValue();
    await viewButton.click();
    await view.waitFor({ state: 'visible' });
    if (scrollView) await checkScrollport(view, viewButton, `${name} View`);
    assert.ok(await withinHost(view), `${name}: View stays in visible host`);
    assert.ok(await hitCenter(viewButton), `${name}: View trigger remains clickable`);
    await noOverflow(`${name} View open`);
    // Tab into the last preference without scrolling the outer document, then
    // verify that it is both painted inside the viewport and pointer-reachable.
    const lastChoice = view.locator('[data-node-detail-choice]');
    for (let index = 0; index < 12 && !(await lastChoice.evaluate(el => el === document.activeElement)); index++) await page.keyboard.press('Tab');
    assert.ok(await lastChoice.evaluate(el => el === document.activeElement), `${name}: last View preference receives Tab focus`);
    assert.ok(await visibleInPanel(lastChoice), `${name}: last View preference scrolls into the visible scrollport`);
    if (scrollView) assert.ok(await view.evaluate(el => el.scrollTop > 0), `${name}: View's inner scroll position changed`);
    await viewButton.click();
    await view.waitFor({ state: 'hidden' });
    assert.equal(await viewButton.getAttribute('aria-expanded'), 'false');
    assert.equal(await wires.inputValue(), before, `${name}: clicking View again does not change wire visibility`);
    await viewButton.press('Enter');
    await page.keyboard.press('Escape');
    await view.waitFor({ state: 'hidden' });
    assert.ok(await viewButton.evaluate(el => el === document.activeElement), `${name}: Escape restores View focus`);

    await moreButton.click();
    await more.waitFor({ state: 'visible' });
    if (scrollMore) await checkScrollport(more, moreButton, `${name} More`);
    assert.ok(await withinHost(more), `${name}: More stays in visible host`);
    assert.ok(await hitCenter(moreButton), `${name}: More trigger remains clickable`);
    await noOverflow(`${name} More open`);
    const shortcuts = more.locator('[data-keyboard-shortcuts]');
    for (let index = 0; index < 12 && !(await shortcuts.evaluate(el => el === document.activeElement)); index++) await page.keyboard.press('Tab');
    assert.ok(await shortcuts.evaluate(el => el === document.activeElement), `${name}: More action receives Tab focus`);
    assert.ok(await visibleInPanel(shortcuts), `${name}: More action is visible and pointer reachable`);
    if (scrollMore) assert.ok(await more.evaluate(el => el.scrollTop > 0), `${name}: More's inner scroll position changed`);
    await page.keyboard.press('Escape');
    await more.waitFor({ state: 'hidden' });
    assert.ok(await moreButton.evaluate(el => el === document.activeElement), `${name}: Escape restores More focus`);
    await moreButton.click();
    await moreButton.click();
    await more.waitFor({ state: 'hidden' });
  };
  const checkMapKey = async (name, scrolls) => {
    await key.click();
    assert.ok(await keyPanel.isVisible(), `${name}: Map key opens`);
    assert.ok(await withinHost(keyPanel), `${name}: Map key stays within host`);
    if (scrolls) await checkScrollport(keyPanel, key, `${name} Map key`);
    const lastRow = keyPanel.locator('.canvas-map-key-item').last();
    await page.keyboard.press('Tab');
    await page.keyboard.press('End');
    assert.ok(await lastRow.evaluate(el => el === document.activeElement), `${name}: End reaches last Map key row`);
    assert.ok(await visibleInPanel(lastRow), `${name}: last Map key row scrolls into view`);
    if (scrolls) assert.ok(await keyPanel.evaluate(el => el.scrollTop > 0), `${name}: Map key's inner scroll position changed`);
    await noOverflow(`${name} Map key open`);
    await page.keyboard.press('Escape');
    // A focused key row can have an explanatory hint; Escape dismisses it first.
    if (await keyPanel.isVisible()) await page.keyboard.press('Escape');
    await keyPanel.waitFor({ state: 'hidden' });
    assert.ok(await key.evaluate(el => el === document.activeElement), `${name}: Escape restores Map key focus`);
  };

  const matrix = [
    { width: 1280, height: 820, name: 'desktop' },
    { width: 390, height: 844, name: 'mobile 390' },
    { width: 320, height: 700, name: 'mobile 320' },
    { width: 740, height: 390, name: 'short landscape' },
    { width: 568, height: 320, name: 'short landscape 568' },
    { width: 195, height: 422, name: '200% page-zoom equivalent (195 × 422 CSS viewport)' },
  ];
  for (const viewport of matrix) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(100);
    if (viewport.width <= 390) {
      for (const title of ['Locals', 'Network', 'Topology', 'Diagnostics']) await activateTab(title, viewport, 'after Topology visit');
      await activateTab('Topology', viewport, 'after Topology visit return');
    }
    const result = await page.evaluate(() => {
      const host = document.querySelector('nodel-topology[data-topology-host]');
      const toolbar = document.querySelector('nodel-toolbar');
      const list = toolbar?.querySelector('.nodel-toolbar-nav-list');
      const labels = ['Locals', 'Network', 'Topology', 'Diagnostics'].map(label =>
        [...(list?.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === label));
      if (!host || !list || labels.some(label => !label)) throw new Error('Expected hosted map and four full navigation labels');
      const bounds = host.getBoundingClientRect();
      const navBounds = labels.map(button => button.getBoundingClientRect());
      const overflow = document.documentElement.scrollWidth > window.innerWidth || document.documentElement.scrollHeight > window.innerHeight;
      return {
        bounds: { top: bounds.top, bottom: bounds.bottom, height: bounds.height },
        nav: { scrollWidth: list.scrollWidth, clientWidth: list.clientWidth, maxRight: Math.max(...navBounds.map(item => item.right)), minLeft: Math.min(...navBounds.map(item => item.left)), height: Math.max(...navBounds.map(item => item.height)) },
        overflow,
        toolbarBottom: parseFloat(getComputedStyle(host.querySelector('.experiment-shell')).getPropertyValue('--map-toolbar-bottom')) || 0,
      };
    });
    assert.ok(!result.overflow, `${viewport.name}: document has no viewport overflow (${JSON.stringify(result)})`);
    assert.ok(result.nav.maxRight <= viewport.width + 1 && result.nav.minLeft >= -1, `${viewport.name}: all toolbar labels are visible (${JSON.stringify(result)})`);
    assert.ok(result.nav.scrollWidth <= result.nav.clientWidth + 1, `${viewport.name}: navigation does not scroll (${JSON.stringify(result)})`);
    assert.ok(result.toolbarBottom > 0 && result.toolbarBottom < result.bounds.height, `${viewport.name}: toolbar inset follows actual host height`);

    await checkPopovers(viewport.name, { scrollView: viewport.height <= 422, scrollMore: viewport.height <= 320 });
    // Move away and back to distinguish a pointer hint from the Escape-restored focus hint.
    await page.mouse.move(0, 0);
    await viewButton.hover();
    const tooltip = root.locator('.canvas-control-tooltip');
    await tooltip.waitFor({ state: 'visible' });
    assert.ok(await withinHost(tooltip), `${viewport.name}: tooltip stays within host (${JSON.stringify(await tooltip.boundingBox())}, host ${JSON.stringify(await root.boundingBox())})`);
    await page.mouse.move(0, 0);
    if (viewport.width === 320) {
      await moreButton.click();
      await more.waitFor({ state: 'visible' });
      const background = await page.locator('nodel-toolbar.topology-nav-toolbar').evaluate(toolbar => {
        const rect = toolbar.getBoundingClientRect();
        for (let y = Math.ceil(rect.top + 1); y < rect.bottom - 1; y += 2) {
          for (let x = Math.ceil(rect.left + 1); x < rect.right - 1; x += 2) {
            const hit = document.elementFromPoint(x, y);
            if (hit && toolbar.contains(hit) && !hit.closest('button, a, input, [tabindex], [role="button"]')) return { x, y };
          }
        }
        return null;
      });
      assert.ok(background, 'locate genuinely non-focusable host toolbar background');
      await page.mouse.click(background.x, background.y);
      await more.waitFor({ state: 'hidden' });
      assert.equal(await moreButton.getAttribute('aria-expanded'), 'false');
    }
    await discovery.click();
    await discoveryPanel.waitFor({ state: 'visible' });
    assert.ok(await withinHost(discoveryPanel), `${viewport.name}: Discovery stays within host`);
    await discovery.click();
    // A hoverable Discovery hint can occupy the area across from the pointer.
    // Dismiss it before separately testing the Map key's pointer target.
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    const layoutStatus = root.locator('[data-topology-layout-status]');
    if (viewport.width === 320) {
      // Exercise the genuine live region/stack without making a layout write.
      await layoutStatus.evaluate(el => { el.textContent = 'Layout saved.'; });
      assert.ok(await withinHost(layoutStatus), 'mobile 320: Layout saved is visible within the host');
      const [statusRect, keyRect] = await Promise.all([layoutStatus.boundingBox(), key.boundingBox()]);
      assert.ok(statusRect.y + statusRect.height <= keyRect.y, 'mobile 320: Layout saved sits above Map key');
    }
    await checkMapKey(viewport.name, viewport.height <= 422);
    if (viewport.width === 320) await layoutStatus.evaluate(el => { el.textContent = ''; });
  }

  // A separate CSS zoom check exercises CSS-length/rectangle conversion. Zoom
  // only the map: CSS zoom on <html> doubles its 100dvh box, unlike browser zoom.
  await page.setViewportSize({ width: 390, height: 844 });
  await root.evaluate(el => { el.style.zoom = '2'; });
  await checkPopovers('200% CSS zoom on the map', { scrollView: true });
  await checkMapKey('200% CSS zoom on the map', true);

  assert.deepEqual(external, [], 'only loopback browser requests are permitted');
  assert.deepEqual(failures, [], failures.join('\n'));
  console.log(`PASS topology host layout (${matrix.map(item => item.name).join(', ')}, 200% map CSS zoom; external requests blocked)`);
} catch (error) {
  console.error(error);
  if (external.length) console.error('Blocked external requests:', external);
  if (failures.length) console.error('Browser failures:', failures);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}

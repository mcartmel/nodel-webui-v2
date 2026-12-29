// Run with node test/konva-discovery-panel.browser.mjs. No requests leave the fixture.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const screenshotDir = process.env.KONVA_DISCOVERY_SCREENSHOT_DIR ?? '/tmp/kilo/konva-discovery-browser';
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-discovery-panel-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });

/** @param {import('@playwright/test').Page} page @param {number} width @param {{ nodes: string, issues: string }} [labels] */
async function checkLoadedHeader(page, width, labels) {
  const toggle = page.locator('[data-discovery-toggle]');
  const panel = page.locator('[data-discovery-panel]');
  // Closing Discovery leaves the pointer on its hoverable summary. Leave it
  // before resizing: the summary can cover the second toolbar row at 320px.
  await page.mouse.move(8, 400);
  await expect(page.locator('.canvas-control-tooltip-discovery')).toHaveCount(0);
  await page.setViewportSize({ width, height: 640 });
  await expect(page.locator('.view-controls > .selection-controls > [data-area-tool]')).toHaveCount(width >= 460 ? 1 : 0);
  await expect(page.locator('.view-controls > [data-zoom-tools]')).toHaveCount(width > 650 ? 1 : 0);
  if (width > 650) await expect(page.locator('[data-view="zoom-in"]')).toBeVisible();
  if (width >= 460) await expect(page.locator('[data-area-tool]')).toBeVisible();
  await expect(page.locator('[data-topology-arrange]')).toBeVisible();
  if (labels) {
    await toggle.evaluate((button, { nodes, issues }) => {
      button.querySelector('[data-discovery-scan-count] b').textContent = nodes;
      button.querySelector('[data-discovery-issue-count] b').textContent = issues;
      button.querySelector('[data-discovery-issue-count]').hidden = false;
    }, labels);
  } else {
    await expect(toggle).toHaveAccessibleName(/Discovery details/);
    await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('5');
  }
  await expect.poll(() => toggle.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const toolbar = document.querySelector('.view-controls');
    const problems = [];
    for (const control of [button, ...toolbar.querySelectorAll('button')]) {
      if (control.closest('[hidden]') || !control.getClientRects().length) continue;
      const { left, right, top, bottom } = control.getBoundingClientRect();
      const name = control.getAttribute('aria-label') || control.textContent.trim();
      if (left < 0 || right > innerWidth || top < 0 || bottom > innerHeight) problems.push(`offscreen: ${name}`);
      for (const [x, y] of [[left + 3, (top + bottom) / 2], [(left + right) / 2, (top + bottom) / 2], [right - 3, (top + bottom) / 2]]) {
        const hit = document.elementFromPoint(x, y);
        if (!control.contains(hit)) problems.push(`${name} blocked at ${x},${y} by ${hit?.localName} ${hit?.getAttribute('class')}`);
      }
    }
    for (const text of button.querySelectorAll('.discovery-toggle-count b')) {
      if (text.closest('[hidden]')) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const fragments = [...range.getClientRects()];
      // The digits remain a single un-clipped presentation unit.
      if (fragments.length !== 1 || fragments.some(rect => rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom)
        || text.getBoundingClientRect().width < 1) problems.push(`split or clipped: ${text.textContent} in ${bounds.width}px`);
    }
    return problems;
  }), `Loaded header at ${width}px`).toEqual([]);
  await toggle.click();
  await expect(panel).toBeVisible();
  await toggle.click();
  await expect(panel).toBeHidden();
}

/** @param {import('@playwright/test').Page} page @param {string} context */
async function checkOpenDiscoveryLayout(page, context) {
  const panel = page.getByRole('dialog', { name: 'Discovery details' });
  const header = panel.locator(':scope > header');
  await expect(page.locator('[data-discovery-toggle]')).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(header.getByRole('button', { name: 'Refresh topology' })).toBeEnabled();
  await expect.poll(() => panel.evaluate(element => {
    const shell = element.closest('.experiment-shell').getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element.querySelector(':scope > header h2'));
    const title = [...range.getClientRects()];
    const buttons = [...element.querySelectorAll(':scope > header button')];
    const problems = [];
    /** @param {DOMRect} a @param {DOMRect} b */
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    /** @param {DOMRect} rect */
    const contained = rect => rect.width > 0 && rect.height > 0 && rect.left >= bounds.left - 1 &&
      rect.right <= bounds.right + 1 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    if (!title.length || !bounds.width || !bounds.height || buttons.length !== 3) problems.push('missing title or actions');
    if (bounds.left < Math.max(0, shell.left) - 1 || bounds.top < Math.max(0, shell.top) - 1 ||
      bounds.right > Math.min(innerWidth, shell.right) + 1 || bounds.bottom > Math.min(innerHeight, shell.bottom) + 1) {
      problems.push(`panel [${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}] escapes canvas [${shell.left},${shell.top},${shell.right},${shell.bottom}] or viewport [${innerWidth},${innerHeight}]`);
    }
    if (Math.abs(bounds.bottom - Math.min(innerHeight, shell.bottom)) > 1) problems.push('sheet is not bottom-docked');
    if (element.scrollWidth > element.clientWidth + 1 || document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) {
      problems.push('horizontal overflow');
    }
    if (!title.every(contained)) problems.push('title is clipped');
    for (const [index, button] of buttons.entries()) {
      const rect = button.getBoundingClientRect();
      const name = button.getAttribute('aria-label');
      if (!contained(rect)) problems.push(`${name} is clipped`);
      if (title.some(fragment => overlaps(fragment, rect))) problems.push(`title overlaps ${name}`);
      if (buttons.slice(index + 1).some(other => overlaps(other.getBoundingClientRect(), rect))) problems.push(`actions overlap ${name}`);
      if (!button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) problems.push(`blocked ${name}`);
    }
    const rows = [...element.querySelectorAll('.discovery-inspection-rows, .discovery-health')];
    for (const row of rows) {
      const counts = [...row.querySelectorAll('b')].map(count => count.getBoundingClientRect());
      const labels = [...row.querySelectorAll('.discovery-result strong, .discovery-health-label')];
      if (counts.length !== 3 || labels.length !== 3 || counts.some((count, index) =>
        Math.abs(count.top - counts[0].top) > 1 || count.bottom > labels[index].getBoundingClientRect().top + 1)) {
        problems.push(`unaligned counts in ${row.className}`);
      }
    }
    return problems;
  }), context).toEqual([]);
}

/** @param {import('@playwright/test').Page} page @param {import('@playwright/test').Locator} panel */
async function checkDiscoveryKeyboardScroll(page, panel) {
  await expect(panel.getByRole('button', { name: 'Refresh topology' })).toBeEnabled();
  await panel.locator('[data-issue-list] summary').first().press('Enter');
  await expect(panel.locator('[data-inspect-owner]')).toHaveCount(6);
  const next = panel.locator('[data-issue-next]');
  const previous = panel.locator('[data-issue-previous]');
  const maxSteps = await panel.locator('button, input, summary').count();
  for (const [width, height, zoom] of [[390, 844, 2], [320, 844, 2], [320, 844, 1.5], [390, 844, 1.25], [650, 320, 1], [1920, 1080, 1]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
    await next.focus();
    const context = `${width}×${height} CSS zoom ${zoom}`;
    const problems = [];
    let targets = 0;
    // Only the initial focus is scripted: scrolling a locator into view would mask occlusion.
    for (const key of ['Shift+Tab', 'Tab']) {
      let faults = 0;
      const end = key === 'Shift+Tab' ? '[data-discovery-info-toggle]' : '[data-issue-next]';
      for (let step = 0; step < maxSteps; step++) {
        await page.keyboard.press(key);
        const result = await panel.evaluate((element, end) => {
          const active = document.activeElement;
          if (!active || !element.contains(active)) throw new Error('Keyboard focus left Discovery');
          const { left, top, width, height } = active.getBoundingClientRect();
          const blocked = [2, height / 2, height - 2].find(y => !active.contains(document.elementFromPoint(left + width / 2, top + y)));
          return {
            blocked: blocked === undefined ? null : `${active.getAttribute('aria-label') || active.textContent.trim()} at y=${top + blocked}`,
            fault: active.matches('[data-inspect-owner]'), done: active.matches(end)
          };
        }, end);
        targets++;
        if (result.blocked) problems.push(`${key}: ${result.blocked}`);
        if (result.fault) faults++;
        if (screenshotDir && zoom === 2 && key === 'Shift+Tab' && result.fault && faults === 3) {
          await page.screenshot({ path: join(screenshotDir, `discovery-focus-${width}-200.png`) });
        }
        if (result.done) break;
      }
      await expect(panel.locator(end)).toBeFocused();
      assert.equal(faults, 6, `${key} traversed all expanded faults`);
    }
    process.stdout.write(`${context}: ${targets} keyboard targets, ${problems.length} misses\n`);
    assert.deepEqual(problems, [], context);
    await page.keyboard.press('Enter');
    await expect(previous).toBeFocused();
    await expect(previous).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(next).toBeFocused();
    await expect(next).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await expect(panel.locator('h2')).toBeFocused();
    await expect(panel.locator('h2')).toBeInViewport({ ratio: 1 });
  }
}

/** @param {import('@playwright/test').Browser} browser @param {string} origin */
async function checkRollingHistoryWarnings(browser, origin) {
  const page = await browser.newPage();
  const unexpected = /** @type {string[]} */ ([]);
  page.on('pageerror', error => unexpected.push(error.message));
  /** @type {Record<string, unknown>} */
  let nodes = { Owner: {} };
  try {
    await page.clock.install();
    await page.route('**/*', route => {
      const { origin: host, pathname } = new URL(route.request().url());
      if (host === origin) {
        if (pathname === '/REST') return route.fulfill({ json: { nodes } });
        if (pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
        if (/^\/nodes\/(Owner|Peer)\/REST\/remote$/.test(pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
        if (!pathname.includes('/REST')) return route.continue();
      }
      unexpected.push(`${host}${pathname}`);
      return route.abort();
    });
    await page.goto(`${origin}/topology-canvas.html?source=local&health=off&previewMs=0&rememberedMap=on`);
    const toggle = page.locator('[data-discovery-toggle]');
    const panel = page.locator('[data-discovery-panel]');
    const refresh = panel.getByRole('button', { name: 'Refresh topology' });
    const warning = panel.locator('[data-discovery-warnings] summary');
    const reasons = panel.locator('[data-discovery-warning-body] p');
    const history = 'The scan skipped some entries. The saved map may be incomplete.';
    const openCleanSession = async () => {
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true', { timeout: 15_000 });
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled');
      await toggle.click();
      await expect(refresh).toBeEnabled();
      await expect(warning).toBeHidden();
    };
    await openCleanSession();

    // A new peer forces a scene patch on the first rolling local inventory poll.
    // The malformed row limits both current coverage and remembered history.
    nodes = { Owner: {}, Peer: {}, Invalid: 5 };
    await page.clock.fastForward(61_000);
    await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('2');
    await warning.click();
    await expect(reasons.first()).toBeVisible();
    await expect(reasons).toHaveText([history, 'Local inventory is incomplete; some local nodes may be missing.']);

    // A clean pass repairs live coverage, not the session's saved-history gap.
    nodes = { Owner: {}, Peer: {} };
    await refresh.click();
    await expect(reasons).toHaveText([history]);
    await expect(refresh).toBeEnabled();
    await page.reload();
    await openCleanSession();
    assert.deepEqual(unexpected, []);
    process.stdout.write('Discovery receives rolling history warnings and distinguishes inventory recovery from a clean session\n');
  } finally { await page.close(); }
}

let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  await checkRollingHistoryWarnings(browser, origin);
  {
    const page = await browser.newPage({ reducedMotion: 'reduce', hasTouch: true });
    try {
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || url.pathname.includes('/REST')) return route.abort();
        if (url.pathname !== '/discovery-busy-fixture') return route.continue();
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
           <html data-topology-navigation-started>
           <meta charset="UTF-8">
           <link rel="stylesheet" href="/src/styles.css">
           <link rel="stylesheet" href="/src/experiments/konva-canvas/topology-map.css">
           <main class="experiment-shell"><header class="experiment-header">
             <button data-discovery-toggle></button><section class="nodel-panel" data-discovery-panel hidden></section>
           </header></main>
          <script type="module">
            import { createDiscoveryPanel } from '/src/experiments/konva-canvas/discovery-panel.ts';
            import { buildLocalGraph } from '/src/experiments/konva-canvas/local-graph.ts';
             const panel = createDiscoveryPanel(document.body, () => false);
            let notify;
            const fault = { kind: 'action', alias: 'Run', targetKey: 'target', endpoint: 'Start',
              state: 'MissingActionPoint', status: 'fault', fault: true, reason: 'Missing action point', checkedAt: Date.now() };
            const owners = new Map([['owner', { name: 'Owner', presence: 'missing', eligible: 1, samples: [fault] }]]);
            const diagnostics = { owners, complete: false, background: true, scanning: true,
              subscribe(listener) { notify = listener; return () => {}; } };
             window.inspections = [];
              panel.bindDiagnostics(diagnostics, (key, sample) => { window.inspections.push([key, sample.endpoint]); return key === 'owner'; });
              document.addEventListener('finish-refresh', () => { diagnostics.scanning = false; notify(new Set()); });
              document.addEventListener('recover-coverage', () => {
                panel.update(buildLocalGraph({ locals: [] }), { discoveries: [], results: [],
                  inventory: { state: 'complete', local: 'known' },
                  counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0 }
                });
              });
             document.addEventListener('seed-issues', () => {
               const extreme = 'node-' + 'X'.repeat(190);
               const encoded = { ...fault, alias: 'alias-' + 'A'.repeat(160) + '%2F%3A%25', reason: 'http://[2001:db8:abcd:1234:ffff:eeee:dddd:cccc]:8443/nodes/LongNode%2Fencoded%25address%3Asegment/', endpoint: 'endpoint-' + 'E'.repeat(180) };
               owners.set('owner', { ...owners.get('owner'), name: extreme, samples: Array.from({ length: 9 }, (_, i) => ({ ...encoded, alias: encoded.alias + i })) });
               for (let i = 0; i < 13; i++) owners.set('extra-' + i, { name: 'Extra ' + String(i).padStart(2, '0'), presence: 'missing', eligible: 1, samples: [fault] });
               owners.set('extra-0', { ...owners.get('extra-0'), eligible: 6, samples: Array.from({ length: 6 }, (_, i) => ({ ...fault, alias: 'Run ' + i })) });
               notify(new Set(owners.keys()));
             });
             document.addEventListener('replace-fault', () => {
               const owner = owners.get('owner');
               owners.set('owner', { ...owner, samples: [{ ...fault, endpoint: 'Replacement' }] });
               notify(new Set(['owner']));
             });
             document.addEventListener('remove-extras', () => {
               const removed = [...owners.keys()].filter(key => key !== 'owner');
               for (const key of removed) owners.delete(key);
               notify(new Set(removed));
             });
          </script>` });
      });
      await page.goto(`${origin}/discovery-busy-fixture`);
      const toggle = page.getByRole('button', { name: /Discovery details/ });
      const count = toggle.locator('[data-discovery-scan-count]');
      const cue = () => count.locator('b').evaluate(element => getComputedStyle(element, '::after').content);
      await expect(toggle).toHaveAccessibleName(/refresh in progress/);
      await expect(toggle).toHaveAttribute('aria-busy', 'true');
      await expect(count).toHaveAttribute('data-coverage', 'limited');
      await expect(count.locator('svg')).toHaveCSS('animation-name', 'none');
      await expect.poll(cue).toBe('"…"');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await expect(count.locator('svg')).toHaveCSS('animation-name', 'discovery-network-pulse');
      await expect.poll(cue).toBe('none');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => { document.dispatchEvent(new Event('finish-refresh')); });
      await expect(toggle).not.toHaveAccessibleName(/refresh in progress/);
      await expect(toggle).toHaveAttribute('aria-busy', 'false');
      await expect.poll(cue).toBe('none');
       await toggle.click();
       const panel = page.getByRole('dialog', { name: 'Discovery details' });
       const warning = panel.locator('[data-discovery-warnings] summary');
       await warning.press('Enter');
       await expect(warning).toBeFocused();
       await page.evaluate(() => { document.dispatchEvent(new Event('recover-coverage')); });
       await expect(warning).toBeHidden();
       await expect(panel.getByRole('button', { name: 'Coverage & timing' })).toBeFocused();
       const locate = panel.getByRole('button', { name: 'Locate Owner' });
      await expect(locate).toBeVisible();
      const faults = panel.getByRole('button', { name: 'Faults 1' });
      await faults.click();
      await expect(faults).toHaveAttribute('aria-pressed', 'true');
       await expect(locate).toHaveCount(1);
       await expect(panel.locator('[data-issue-empty]')).toBeEmpty();
       await expect(panel.locator('[data-inspect-owner]')).toHaveCount(0);
       await page.evaluate(() => { document.dispatchEvent(new Event('seed-issues')); });
       const list = panel.locator('[data-issue-list]');
       const layoutMeasurements = [];
       await expect(list.locator(':scope > li')).toHaveCount(12);
       await expect(panel.locator('[data-issue-count]')).toHaveText('14 affected nodes');
       await checkDiscoveryKeyboardScroll(page, panel);
       for (const width of [320, 390, 400, 401, 460, 471, 650, 651]) {
         await page.setViewportSize({ width, height: 640 });
         const measurement = await panel.evaluate(element => ({
           panel: element.scrollWidth - element.clientWidth,
           list: element.querySelector('[data-issue-list]').scrollWidth - element.querySelector('[data-issue-list]').clientWidth,
           page: document.documentElement.scrollWidth - document.documentElement.clientWidth
         }));
         layoutMeasurements.push({ width, ...measurement });
         assert.ok(measurement.panel <= 1 && measurement.list <= 1 && measurement.page <= 1, `overflow at ${width}px: ${JSON.stringify(measurement)}`);
       }
       process.stdout.write(`Long-content layout max scroll overflow: panel ${Math.max(...layoutMeasurements.map(item => item.panel))}px, issues ${Math.max(...layoutMeasurements.map(item => item.list))}px, page ${Math.max(...layoutMeasurements.map(item => item.page))}px at ${layoutMeasurements.map(item => item.width).join('/') }px\n`);
       const pager = panel.getByRole('navigation', { name: 'Topology issue pages' });
       const previous = pager.getByRole('button', { name: 'Previous issue page' });
       await pager.getByRole('button', { name: 'Next issue page' }).press('Enter');
       await expect(pager).toContainText('Page 2 of 2');
       await expect(previous).toBeFocused();
       await expect(list.locator(':scope > li')).toHaveCount(2);
       const longName = 'node-' + 'X'.repeat(190);
       const fullName = list.getByRole('button', { name: longName, exact: true });
       await expect(fullName).toHaveText(longName);
       await expect(fullName).toHaveCSS('user-select', 'text');
       await expect(fullName).toHaveCSS('text-overflow', 'ellipsis');
       for (const width of [390, 320]) {
         await page.setViewportSize({ width, height: 844 });
         await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
         await previous.focus();
         await expect(previous).toBeFocused();
         // Reverse through the disclosure and Locate, without scripted scrolling.
         for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab');
         await expect(fullName).toBeFocused();
         await expect(fullName).toBeInViewport({ ratio: 1 });
         const compact = await fullName.evaluate(button => {
           const { left, top, width, height } = button.getBoundingClientRect();
           return button.scrollWidth > button.clientWidth && button.clientHeight <= 32 &&
             [2, height / 2, height - 2].every(y => button.contains(document.elementFromPoint(left + width / 2, top + y)));
         });
         assert.ok(compact, `Long name must be compact and unobscured at ${width}px, 200% CSS zoom`);
         if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `discovery-page2-${width}-200.png`) });
         await page.keyboard.press('Enter');
         await expect(fullName).toBeFocused();
         await expect(fullName).toBeInViewport({ ratio: 1 });
         await expect(list.locator('[data-issue-full-name]')).toHaveText(longName);
         await page.keyboard.press('Escape');
         await page.keyboard.press('Enter');
       }
       await page.evaluate(() => { document.documentElement.style.zoom = ''; });
       const detail = list.locator('[data-issue-full-name]');
       await expect(detail).toHaveCount(0);
       const compactHeight = await fullName.evaluate(button => button.clientHeight);
       await fullName.tap();
       await expect(list.locator('[data-discovery-feedback]')).toContainText('Not on map yet');
       await expect(detail).toHaveText(longName);
       await expect(detail).toHaveCSS('user-select', 'text');
       await expect(detail).toBeInViewport({ ratio: 1 });
       assert.ok(await detail.evaluate(span => span.scrollWidth <= span.clientWidth + 1 && span.clientHeight > 32));
       await expect(fullName).toHaveJSProperty('clientHeight', compactHeight);
       if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'discovery-deferred-touch-320.png') });
       await page.keyboard.press('Escape');
       await page.keyboard.press('Enter');
       await expect(detail).toHaveCount(0);
       await page.setViewportSize({ width: 650, height: 320 });
       const finalSummary = list.locator('summary').last();
       await finalSummary.focus();
       await finalSummary.press('Shift+Tab');
       const focusedLocate = page.locator('[data-locate-owner]').last();
       await expect(focusedLocate).toBeFocused();
       await expect(focusedLocate).toBeInViewport();
       const locateHit = await focusedLocate.evaluate(element => {
         const rect = element.getBoundingClientRect();
         return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
       });
       assert.equal(locateHit, true, 'reverse-Tab Locate target remains unobscured in short landscape');
       await page.setViewportSize({ width: 320, height: 640 });
       for (const zoom of [1.25, 1.5, 2]) {
         await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
         await expect.poll(() => panel.evaluate(element => element.scrollWidth - element.clientWidth), `panel overflow at CSS zoom ${zoom}`).toBeLessThanOrEqual(1);
       }
       await page.evaluate(() => { document.documentElement.style.zoom = ''; });
       await page.setViewportSize({ width: 650, height: 320 });
       await expect.poll(() => panel.evaluate(element => element.scrollWidth - element.clientWidth), 'short landscape panel overflow').toBeLessThanOrEqual(1);
       await page.setViewportSize({ width: 320, height: 640 });
       const summaries = list.locator('summary');
       await summaries.first().press('Space');
       await expect(list.locator('details[open]')).toHaveCount(1);
       await summaries.last().press('Enter');
       await expect(list.locator('details[open]')).toHaveCount(1);
       await expect(list.locator('[data-inspect-owner]')).toHaveCount(6);
       const showMore = list.getByRole('button', { name: /Show more/ });
       await page.setViewportSize({ width: 650, height: 320 });
       await showMore.focus();
       await showMore.press('Shift+Tab');
       const precedingFault = page.locator('[data-inspect-owner]').last();
       await expect(precedingFault).toBeFocused();
       await expect(precedingFault).toBeInViewport();
       await page.setViewportSize({ width: 320, height: 640 });
       await showMore.click();
       await expect(list.locator('[data-inspect-owner]')).toHaveCount(9);
       await expect.poll(() => panel.evaluate(element => element.scrollWidth - element.clientWidth), 'expanded Discovery horizontal overflow').toBeLessThanOrEqual(1);
       await expect.poll(() => list.evaluate(element => element.scrollWidth - element.clientWidth), 'expanded issue list horizontal overflow').toBeLessThanOrEqual(1);
       await expect.poll(() => list.locator('.discovery-faults').last().evaluate(element => element.scrollWidth - element.clientWidth), 'expanded fault details horizontal overflow').toBeLessThanOrEqual(1);
       await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
       const stickyOverlap = await panel.evaluate(element => {
         const header = element.querySelector('header')?.getBoundingClientRect();
         const pager = element.querySelector('[data-issue-pagination]')?.getBoundingClientRect();
         return Boolean(header && pager && header.bottom > pager.top);
       });
       assert.equal(stickyOverlap, false, 'sticky header and pager do not overlap');
       await panel.evaluate(element => { element.scrollTop = 0; });
       const inspect = panel.getByRole('button', { name: /Inspect action binding alias-.*node-X{190}/ }).first();
       await expect(inspect).toBeVisible();
       // Press near the start of this tall button so the scroll position remains
       // reachable when nine long faults are replaced by one short row.
       await summaries.last().evaluate(summary => summary.scrollIntoView({ block: 'center' }));
       const inspectBox = await inspect.boundingBox();
       assert.ok(inspectBox && inspectBox.width >= 32 && inspectBox.height >= 32, 'expanded fault action has a usable hit target');
       await page.mouse.move(inspectBox.x + inspectBox.width / 2, inspectBox.y + 12);
       await page.mouse.down();
       await expect(inspect).toBeFocused();
       const scroll = await panel.evaluate(element => element.scrollTop);
       await page.evaluate(() => { document.dispatchEvent(new Event('replace-fault')); });
       await page.mouse.up();
       await expect(summaries.last()).toBeFocused();
       await expect(panel).toHaveJSProperty('scrollTop', scroll);
       assert.deepEqual(await page.evaluate(() => JSON.stringify(window.inspections)), '[]');
       await page.evaluate(() => { document.dispatchEvent(new Event('remove-extras')); });
       await expect(pager).toBeHidden();
       await expect(panel.locator('[data-issue-count]')).toHaveText('1 affected node');
       await expect(summaries.last()).toBeFocused();
       const replacementInspect = panel.getByRole('button', { name: /Inspect action binding Run on node-X{190}/ });
       await replacementInspect.press('Enter');
       assert.deepEqual(await page.evaluate(() => JSON.stringify(window.inspections)), '[["owner","Replacement"]]');
       await expect(panel).toBeHidden();
    } finally { await page.close(); }
  }
  for (const remembered of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 },
      hasTouch: !remembered, colorScheme: remembered ? 'light' : 'dark' });
    const errors = [], requests = /** @type {string[]} */ ([]);
    page.setDefaultTimeout(5000);
    // Keep the real Sound read in flight without letting its request deadline
    // expire while Chromium checks pending UI and captures screenshots.
    await page.clock.install({ time: new Date(0) });
    await page.clock.pauseAt(new Date(10_000));
    let soundStarted = false;
    let rendererStarted = false;
    let release = () => {};
    const delayed = new Promise(resolve => { release = () => resolve(true); });
    let releaseRenderer = () => {};
    const renderer = new Promise(resolve => { releaseRenderer = () => resolve(true); });
    let inventoryOnly = false;
    const projector = remembered ? 'Projector' : 'Projector' + 'VeryLongUnbrokenNodeName'.repeat(8);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
      const path = url.pathname;
      if (path === '/src/experiments/konva-canvas/main.ts') { rendererStarted = true; await renderer; }
      if (!path.includes('/REST')) return route.continue();
      requests.push(path);
      if (path === '/REST') return route.fulfill({ json: { nodes: { Controller: {}, Screen: {}, Sound: {}, [projector]: {} } } });
      if (path === '/REST/nodeURLs' && inventoryOnly) return route.abort('connectionrefused');
      if (path === '/REST/nodeURLs' || path === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (path === '/nodes/Controller/REST/remote/schema') return route.fulfill({ status: 404 });
      if (inventoryOnly && path.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
      if (path === '/nodes/Controller/REST/remote') return route.fulfill({ json: { actions: {
        Start: { node: 'Screen', action: 'Wake' }, Power: { node: projector, action: 'On' },
        Stop: { node: 'Unadvertised', action: 'Off' }
      }, events: {} } });
      if (path === '/nodes/Screen/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
      if (path === '/nodes/Sound/REST/remote') { soundStarted = true; await delayed; return route.fulfill({ json: { actions: {}, events: {} } }); }
      if (path === `/nodes/${projector}/REST/remote`) return route.abort('connectionrefused');
      errors.push(path);
      return route.abort();
    });
    try {
      // Request counts below measure Locate, not independent health telemetry.
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&refresh=off&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`, { waitUntil: 'commit' });
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.locator('[data-discovery-panel]');
      const stats = panel.locator('[data-map-stats]');
      const mapDetails = panel.locator('[data-map-disclosure] details');
      const mapSummary = mapDetails.locator('summary');
      const scope = panel.locator('[data-inventory-scope]');
      const coverage = panel.locator('header').getByRole('button', { name: 'Coverage & timing' });
       const coverageBody = panel.getByRole('region', { name: 'Coverage & timing' });
       const scanTotals = panel.locator('[data-discovery-total]');
      const activateCoverage = () => remembered ? coverage.press('Enter') : coverage.tap();
      const inspection = panel.getByRole('group', { name: /^Inspection results:/ });
      const pending = inspection.locator('[data-discovery-pending]');
      const breakdown = panel.locator('[data-failure-breakdown]');
      const evidence = async (/** @type {string} */ name) => {
        if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `discovery-${name}-${remembered ? 'remembered' : 'live'}.png`), animations: 'disabled' });
      };
      const checkMore = async () => {
        const more = page.getByRole('button', { name: 'More', exact: true });
        const menu = page.locator('[data-more-popover]');
        await page.setViewportSize({ width: 390, height: 640 });
        await more.hover();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await more.click();
        await expect(menu).toBeVisible();
        await expect(page.locator('.canvas-control-tooltip')).toHaveCount(0);
        const visibleActions = menu.locator('button.nodel-menu-item:visible');
        await expect(menu.getByRole('button', { name: 'Import / export layout…' })).toBeVisible();
        for (const action of await visibleActions.all()) {
          await expect(action.locator('svg')).toHaveAttribute('aria-hidden', 'true');
          await expect(action.locator('svg')).toBeVisible();
          await expect(action.locator('.canvas-menu-label')).toBeVisible();
          await expect(action.locator('.canvas-menu-label')).not.toBeEmpty();
        }
        const shortcutsAction = menu.getByRole('button', { name: 'Keyboard shortcuts' });
        await shortcutsAction.hover();
        await shortcutsAction.focus();
        await expect(page.locator('.canvas-control-tooltip')).toHaveCount(0);
        if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'topology-more-open-mobile-390.png'), fullPage: true, animations: 'disabled' });
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await page.mouse.move(8, 100);
        await more.hover();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await page.mouse.move(8, 100);
        await more.click();
        await menu.getByRole('button', { name: 'Keyboard shortcuts' }).click();
        const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
        await expect(shortcuts).toBeVisible();
        await shortcuts.evaluate(element => { element.scrollTop = 0; });
        if (screenshotDir) await shortcuts.screenshot({ path: join(screenshotDir, 'topology-key-open-mobile-390.png'), animations: 'disabled' });
        await page.getByRole('button', { name: 'Close' }).click();
      };
      const expectPanelFit = async () => {
        await expect.poll(() => panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
        await expect(stats).toBeInViewport();
        await expect.poll(() => stats.evaluate(table => table.scrollWidth - table.clientWidth)).toBe(0);
        await expect.poll(() => stats.evaluate(table => {
          const panelBounds = table.closest('[data-discovery-panel]')?.getBoundingClientRect();
          const bounds = table.getBoundingClientRect();
          return Boolean(panelBounds && bounds.left >= panelBounds.left && bounds.right <= panelBounds.right);
        })).toBe(true);
      };
      await expect.poll(async () => {
        await page.clock.runFor(32);
        return soundStarted && rendererStarted && (await toggle.locator('[data-discovery-scan-count] b').textContent()) === '5';
      }, { intervals: [25], timeout: 10_000 }).toBe(true);
      await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('5');
      await page.setViewportSize({ width: 390, height: 844 });
      await toggle.click();
      await expect(panel).toBeVisible();
      await expect(mapSummary).toHaveText('On this map');
      await expect(mapDetails).toHaveJSProperty('open', false);
      await expect(stats).not.toBeInViewport();
      await expect(panel.locator('[data-map-stats] caption')).toHaveText('On this map');
      await expect(panel.locator('[data-map-stats] tbody tr')).toHaveCount(2);
      await expect(scope).toContainText('HTTP advertisements only');
      await expect(stats.getByText('Unavailable')).toHaveCount(2);
      await expect(pending).toBeInViewport({ ratio: 1 });
      await expect(pending).toHaveText(/^[1-9]\d* pending$/i);
      await expect(inspection).toHaveAccessibleName(new RegExp(`${await pending.textContent()}$`, 'i'));
      await expect(panel.locator('[data-discovery-strip] .is-pending')).not.toHaveCSS('background-image', 'none');
      await evidence('pre-attachment-390x844');
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expect(pending).toBeInViewport({ ratio: 1 });
      await evidence('pre-attachment-1920x1080');
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(coverage).toHaveAttribute('aria-expanded', 'false');
      await expect(scope).toBeHidden();
      await activateCoverage();
      await expect(coverage).toHaveAttribute('aria-expanded', 'true');
      await expect(coverage).toHaveAttribute('aria-controls', await coverageBody.getAttribute('id'));
       await expect(coverageBody).toBeInViewport({ ratio: 1 });
       await expect(coverageBody.locator('[data-discovery-total]')).toHaveText('Map unavailable · 5 in scan · 4 local · 1 other');
      await expect(coverageBody).toContainText('Last finished pass');
      await expect(panel.locator('[data-discovery-info] summary')).toBeHidden();
      await expect(scope).toBeVisible();
      await expect(scope).toHaveAttribute('data-hint', /Current includes nodes known only from current bindings/);
      if (remembered) await expect(coverage).toBeFocused();
      await activateCoverage();
      await expect(coverage).toHaveAttribute('aria-expanded', 'false');
      await expect(scope).toBeHidden();
      await mapSummary.click();
      await stats.scrollIntoViewIfNeeded();
      await expectPanelFit();
      await page.setViewportSize({ width: 390, height: 640 });
      await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await expect(coverage).toBeInViewport({ ratio: 1 });
      await activateCoverage();
      await expect(panel).toHaveJSProperty('scrollTop', 0);
      await expect(coverageBody).toBeInViewport({ ratio: 1 });
      await expect(mapDetails).toHaveJSProperty('open', true);
      await activateCoverage();
      await mapSummary.click();
         await expect(mapDetails).toHaveJSProperty('open', false);
         await expect(scanTotals).toHaveCount(1);
         await expect(scanTotals).toBeHidden();
      await page.setViewportSize({ width: 390, height: 844 });
      await panel.evaluate(element => { element.scrollTop = 0; });
      releaseRenderer();
      release();
      await page.clock.resume();
      const locate = panel.getByRole('button', { name: /Locate Projector/i });
      await expect(locate).toBeVisible();
       await expect(panel.locator('[data-issue-list] > li')).toHaveCount(2);
      await expect(panel.getByRole('button', { name: /Locate Unadvertised/i })).toHaveCount(1);
      await expect(breakdown).toBeHidden();
      await expect(inspection).toHaveAccessibleName(/\b0 pending$/i);
      await expect(pending).toBeHidden();
      await expect(panel.locator('[data-discovery-strip] .is-pending')).toHaveCount(0);
      await expect(stats.locator('tbody tr').first().locator('td')).toHaveText(['5', '0', '5']);
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled');
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true');
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      const firstIssue = panel.locator('[data-issue-list] > li').first();
      for (const [width, height] of [[390, 844], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        if (width === 1920) await expect(panel).toHaveCSS('width', '432px');
        await expect(mapDetails).toHaveJSProperty('open', false);
        await expect(panel).toHaveJSProperty('scrollTop', 0);
        await expect(firstIssue, `Unscrolled first issue at ${width}×${height}`).toBeInViewport({ ratio: 1 });
        await evidence(`settled-${width}x${height}`);
       }
       await page.setViewportSize({ width: 390, height: 844 });
       await activateCoverage();
       await expect(coverageBody.locator('[data-discovery-total]')).toHaveText('5 on map · 5 in scan · 4 local · 1 other');
       await expect(scanTotals).toBeVisible();
       await activateCoverage();
       await expect(scanTotals).toBeHidden();
       await inspection.getByRole('button', { name: 'Failed 2' }).click();
      await expect(breakdown.getByRole('button', { name: 'No route 1' })).toBeVisible();
      const unreachable = breakdown.getByRole('button', { name: 'Unreachable 1' });
      await unreachable.press('Enter');
      await expect(unreachable).toHaveAttribute('aria-pressed', 'true');
      await expect(unreachable).toBeFocused();
       await expect(panel.locator('[data-issue-list] > li')).toHaveCount(1);
      await expect(locate).toBeVisible();
      await panel.getByRole('button', { name: 'Clear filter' }).click();
       await expect(panel.locator('[data-issue-list] > li')).toHaveCount(2);
      const bounds = await panel.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height + 1);
      await page.keyboard.press('Escape');
      await expect(toggle).toBeFocused();
      await expect(panel).toBeHidden();
      if (remembered) {
        await expect(toggle).toHaveAccessibleName(/Discovery details/);
        await checkMore();
        await page.setViewportSize({ width: 1280, height: 800 });
      }
      await toggle.click();
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await expect(panel).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-view-popover]')).toBeHidden();
      const before = [...requests];
      if (remembered) { await toggle.press('Enter'); await locate.press('Enter'); }
      else {
        await toggle.tap();
        const issueName = panel.getByRole('button', { name: projector, exact: true });
        assert.ok(await issueName.evaluate(button => button.scrollWidth > button.clientWidth));
        await issueName.tap();
      }
      await expect(panel).toBeHidden();
      const inspectedName = page.locator('.canvas-binding-node-name');
      await expect(inspectedName).toHaveText(projector);
      if (remembered) await inspectedName.evaluate(element => {
        const name = 'projector-' + 'VeryLongUnbrokenNodeName'.repeat(8);
        element.textContent = name;
        element.setAttribute('aria-label', name);
      });
      if (remembered) await inspectedName.click();
      else await inspectedName.tap();
      await expect(inspectedName).toBeFocused();
      await expect(inspectedName).toHaveCSS('white-space', 'normal');
      await expect(inspectedName).toContainText('VeryLongUnbrokenNodeName'.repeat(8));
      if (!remembered) await evidence('touch-inspector-reveal');
       await page.setViewportSize({ width: 390, height: 844 });
      await page.keyboard.press('Escape');
      await expect(page.locator('.canvas-stage')).toBeFocused();
      await toggle.click();
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Close discovery details' }).click();
      await expect(toggle).toBeFocused();
      await toggle.click();
      await mapSummary.click();
      await stats.scrollIntoViewIfNeeded();
      await expectPanelFit();
      if (screenshotDir) await stats.screenshot({ path: join(screenshotDir, `discovery-counts-${remembered ? 'remembered' : 'live'}.png`), animations: 'disabled' });
      // Inventory coverage and per-node reachability are independent. Previously
      // drawn cards from the stored map are not additional current discoveries.
      assert.deepEqual(requests, before, 'Locating a node must not trigger a fresh lookup');
      inventoryOnly = true;
      await page.reload();
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled');
      await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('4');
      await expect(toggle.locator('[data-discovery-scan-count]')).toHaveAttribute('data-coverage', 'limited');
      await toggle.click();
      const warningSummary = panel.locator('[data-discovery-warnings] summary');
      await warningSummary.click();
      await expect(panel.locator('[data-discovery-warning-body]')).toBeVisible();
      await expect(panel.locator('[data-discovery-warning-body]')).toContainText(/advertisement/i);
      await expect(inspection).toHaveAccessibleName(/4 inspected, 0 partial, 0 failed, 0 pending/i);
       await expect(panel.locator('[data-issue-list] > li')).toHaveCount(0);
      await expect(panel.locator('[data-map-stats]')).toContainText('Nodes');
      await expect(page.locator('[data-inventory-scope]')).toHaveAttribute('data-hint', /Current includes nodes known only from current bindings/);
      assert.deepEqual(errors, []);
      process.stdout.write(`${remembered ? 'Remembered desktop' : 'Live-only touch'} discovery and navigation passed\n`);
    } finally { releaseRenderer(); release(); await page.close(); }
  }

  {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
    const unexpected = [];
    await page.route('**/*', route => {
      const { origin: host, pathname } = new URL(route.request().url());
      if (host === origin) {
        if (pathname === '/REST') return route.fulfill({ json: { nodes: { MapNode0: {}, MapNode1: {}, MapNode2: {}, MapNode3: {}, MapNode4: {} } } });
        if (pathname === '/REST/nodeURLs' || pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
        const owner = /^\/nodes\/MapNode(\d+)\/REST\/remote$/.exec(pathname);
        if (owner) return route.fulfill({ json: owner[1] === '0' ? null : { actions: {}, events: {} } });
        if (!pathname.includes('/REST')) return route.continue();
      }
      unexpected.push(`${host}${pathname}`);
      return route.abort();
    });
    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&previewMs=0&rememberedMap=on`);
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true', { timeout: 15_000 });
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled', { timeout: 20_000 });
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      const toggle = page.locator('[data-discovery-toggle]');
      for (const [width, height] of [[390, 844], [320, 844], [320, 640]]) {
        await page.setViewportSize({ width, height });
        await toggle.click();
        for (const zoom of [2, 1.5, 1.25, 1]) {
          await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
          await checkOpenDiscoveryLayout(page, `${width}×${height} at CSS zoom ${zoom}`);
          if (zoom === 2) {
            await page.getByRole('button', { name: 'Locate MapNode0' }).click({ trial: true });
            await page.locator('[data-discovery-panel]').evaluate(element => { element.scrollTop = 0; });
          }
        }
        await toggle.click();
      }
      const widths = [471, 320, 355, 390, 400, 401, 459, 460, 470, 576, 600, 601, 650, 651];
      for (const width of widths) await checkLoadedHeader(page, width);
      // Select a real card where Remove first shows its full label, then resize
      // across both tool overflow boundaries with the selection still active.
      await page.setViewportSize({ width: 471, height: 640 });
      await page.getByRole('button', { name: 'Select tool' }).click();
      await page.locator('.canvas-stage').press('Shift+Space');
      await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
      const remove = page.locator('[data-remove-saved-selection]');
      for (const width of widths) {
        await checkLoadedHeader(page, width);
        await expect(remove).toBeVisible();
      }
      await page.locator('.canvas-stage').press('Escape');
      await expect(remove).toBeHidden();
      process.stdout.write('Loaded remembered-mode header fits with and without selection: compact scan and issue counts\n');
      for (const [nodes, issues] of [['451 nodes', '184 issues'], ['1204 nodes', '1,002 issues']]) {
        for (const width of widths) {
          // Stress the actual loaded controls without waiting minutes for the
          // rate-limited scan. Opening details restores the live issue label.
          await checkLoadedHeader(page, width, { nodes, issues });
        }
        process.stdout.write(`Loaded remembered-mode header fits: ${nodes}, ${issues}\n`);
      }
      // A hosted canvas occupies only part of the page; the same open sheet
      // must stay inside that root rather than docking to the viewport bottom.
      await page.setViewportSize({ width: 1000, height: 1000 });
      await page.locator('.experiment-shell').evaluate(root => {
        const host = document.createElement('div');
        host.style.cssText = 'inline-size: 320px; block-size: 360px; margin: 20px';
        root.before(host);
        host.append(root);
      });
      await toggle.click();
      for (const zoom of [1, 1.25, 1.5, 2]) {
        await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
        await checkOpenDiscoveryLayout(page, `smaller hosted canvas at CSS zoom ${zoom}`);
      }
      await page.getByRole('button', { name: 'Close discovery details' }).click();
      await expect(toggle).toBeFocused();
      process.stdout.write('Open Discovery fits at 100/125/150/200% CSS zoom with Refresh enabled on mobile and in a smaller host\n');
      assert.deepEqual(unexpected, []);
    } finally { await page.close(); }
  }

  for (const remembered of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // The held response must not race the 3s request deadline while Playwright
    // opens panels and checks the before/after scenes. Advance the browser
    // clock only while a paint or background scheduler step is needed.
    await page.clock.install({ time: new Date(0) });
    await page.clock.pauseAt(new Date(10_000));
    const until = (/** @type {() => Promise<boolean>} */ condition) => expect.poll(async () => {
      await page.clock.runFor(32);
      return condition();
    }, { intervals: [25], timeout: 10_000 }).toBe(true);
    const remote = origin.replace('127.0.0.1:', 'localhost:');
    const names = Array.from({ length: 45 }, (_, index) => `Member${String(index).padStart(2, '0')}`);
    const advertisements = names.map(node => ({ node, address: `${remote}/nodes/${node}/` }));
    const unexpected = /** @type {string[]} */ ([]);
    let releasePeer = () => {};
    const peer = new Promise(resolve => { releasePeer = () => resolve(true); });
    let peerStarted = false;
    await page.route('**/*', async route => {
      const { origin: host, pathname } = new URL(route.request().url());
      // Member00's nonempty bindings can trigger a follow-up schema read.
      if (host === remote && pathname === '/nodes/Member00/REST/remote/schema') {
        return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': origin } });
      }
      if (host === remote && /^\/nodes\/Member\d{2}\/REST\/remote$/.test(pathname)) {
        const first = pathname.includes('/Member00/');
        if (first) { peerStarted = true; await peer; }
        return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: { actions: first ? { Late: { node: 'Late peer', action: 'Run' } } : {}, events: {} } });
      }
      if (host === origin) {
        if (pathname === '/REST') return route.fulfill({ json: { nodes: { Controller: {} } } });
        if (pathname === '/nodes/Controller/REST/remote/schema') return route.fulfill({ status: 404 });
        if (pathname === '/nodes/Controller/REST/remote') return route.fulfill({ json: { actions: { Start: { node: 'Member00', action: 'Run' } }, events: {} } });
        if (pathname === '/REST/nodeURLs') return route.fulfill({ json: advertisements });
        if (pathname === '/REST/nodeURLsForNode') {
          const body = route.request().postData();
          return route.fulfill({ json: advertisements.filter(({ node }) => body === JSON.stringify({ name: node })) });
        }
        if (!pathname.includes('/REST')) return route.continue();
      }
      unexpected.push(`${host}${pathname}`);
      return route.abort();
    });
    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&refresh=off&rememberedMap=${remembered ? 'on' : 'off'}`);
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.locator('[data-discovery-panel]');
      const nodes = panel.locator('[data-map-stats] tbody tr').nth(0).locator('td');
      const wires = panel.locator('[data-map-stats] tbody tr').nth(1).locator('td');
      const scan = panel.locator('[data-discovery-total]');
      const scene = page.locator('[data-fixture-summary]');
      const waitForShown = (/** @type {number} */ count) => until(async () =>
        (await scene.textContent())?.split(' · ')[1] === `${count} shown`);
      await until(async () => peerStarted && await page.locator('.canvas-stage[data-route-ready="true"]').count() === 1);
      await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('46');
      await toggle.click();
      // Route-ready and numeric cells can describe the first one-card paint.
      // Advance placement frames until the renderer shows the bound peer.
      await waitForShown(2);
      await expect(nodes).toHaveText(['2', '0', '2']);
      await expect(wires).toHaveText(['1', '0', '1']);
      await expect(scan).toBeHidden();
      await expect(scan).toHaveText('2 on map · 46 in scan · 1 local · 45 other');
      await page.locator('[data-more-tools]').click();
      await page.locator('[data-topology-show-all]').click();
      await waitForShown(46);
      await toggle.click();
      await expect(nodes).toHaveText(['46', '0', '46']);
      await expect(wires).toHaveText(['1', '0', '1']);
      await expect(scan).toHaveText('46 on map · 46 in scan · 1 local · 45 other');
      await expect(scene).toContainText('46 shown');
      releasePeer();
      await waitForShown(47);
      await expect(nodes).toHaveText(['47', '0', '47']);
      await expect(wires).toHaveText(['2', '0', '2']);
      await expect(scan).toHaveText('47 on map · 47 in scan · 1 local · 46 other');
      await expect(scene).toContainText('47 shown');
      assert.deepEqual(unexpected, []);
      process.stdout.write(`${remembered ? 'Remembered' : 'Live-only'} discovery counts follow deferred reveal and late enrichment\n`);
    } finally { releasePeer(); await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

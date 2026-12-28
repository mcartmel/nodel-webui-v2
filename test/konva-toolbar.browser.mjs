// Mocked Chromium coverage for the action menu and keyboard-reference dialog.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-toolbar-vite-cache', server: { host: '127.0.0.1', port: 0, open: false, hmr: false } });
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const unexpected = /** @type {string[]} */ ([]);
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin === origin && !/\/REST(?:\/|$)/.test(target.pathname)) return route.continue();
    unexpected.push(target.href);
    return route.abort();
  });
  await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
  await expect(page.locator('.konvajs-content canvas').first()).toBeVisible();

  const more = page.getByRole('button', { name: 'More', exact: true });
  await expect(more).toContainText('More');
  await expect(more.locator('svg')).toHaveAttribute('aria-hidden', 'true');
  const menu = page.locator('[data-more-popover]');
  const shortcuts = page.getByRole('button', { name: 'Keyboard shortcuts' });
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  const selectionHint = page.locator('[data-selection-hint]');
  for (const tool of ['Pan', 'Select']) {
    const control = page.getByRole('button', { name: `${tool} tool` });
    await expect(control).toHaveAttribute('aria-describedby', 'topology-selection-hint');
    await control.click();
    await expect(selectionHint).toContainText(tool === 'Pan' ? 'drag the canvas' : 'hold Space and start dragging on empty canvas');
  }
  for (const width of [320, 390, 460, 650, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    const moreBounds = await more.boundingBox();
    assert.ok(moreBounds && moreBounds.width >= 64 && moreBounds.x >= 0 && moreBounds.x + moreBounds.width <= width,
      `More icon and label fit ${width}px: ${JSON.stringify(moreBounds)}`);
    await more.click();
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, `More menu fits ${width}px: ${JSON.stringify(bounds)}`);
    await shortcuts.click();
    await expect(menu).toBeHidden();
    await expect(dialog).toBeVisible();
    const dialogBounds = await dialog.boundingBox();
    assert.ok(dialogBounds && dialogBounds.x >= 0 && dialogBounds.x + dialogBounds.width <= width, `dialog fits ${width}px: ${JSON.stringify(dialogBounds)}`);
    await expect(dialog.getByText('Space tap', { exact: true }).locator('kbd')).toHaveText('Space');
    await expect(dialog.getByText('Hold Space + drag', { exact: true }).locator('kbd')).toHaveText('Space');
    await expect(dialog.getByText('Shift + Space', { exact: true }).locator('kbd')).toHaveText(['Shift', 'Space']);
    await expect(dialog).toContainText('Trace the focused port in both Pan and Select on a discovered map.');
    await expect(dialog).toContainText('In Select, drag on empty canvas to pan. In Pan, just drag on empty canvas; no key is needed.');
    await expect(dialog).toContainText('In Select, add or remove the focused card from the selection.');
    await expect(dialog).toContainText('Undo the last move, resize, arrangement, or area edit');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();
    await expect(menu).toBeHidden();
    await more.click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();
  }
  await expect(page.locator('[data-area-tool]')).toBeHidden();
  assert.deepEqual(unexpected, [], 'synthetic UI issues no REST or external requests');
  await page.close();

  const local = await browser.newPage({ viewport: { width: 680, height: 720 } });
  await local.route('**/*', route => {
    const { origin: target, pathname } = new URL(route.request().url());
    if (target === origin) {
      if (!/\/REST(?:\/|$)/.test(pathname)) return route.continue();
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { ToolbarFixture: {} } } });
      if (pathname === '/REST/nodeURLs' || pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (pathname === '/nodes/ToolbarFixture/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
    }
    unexpected.push(route.request().url());
    return route.abort();
  });
  await local.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=on&refresh=off`);
  const localMore = local.getByRole('button', { name: 'More', exact: true });
  const localMenu = local.locator('[data-more-popover]');
  const undo = local.getByRole('button', { name: 'Undo last move' });
  /** @param {number} width */
  const resize = width => local.setViewportSize({ width, height: 720 });
  await expect(local.locator('[data-area-tool]')).toBeVisible({ timeout: 15_000 });
  for (const { selector, wide, narrow } of [
    { selector: '[data-view="zoom-out"]', wide: 680, narrow: 650 },
    { selector: '[data-area-tool]', wide: 460, narrow: 459 },
  ]) {
    const tool = local.locator(selector);
    const overflow = localMenu.locator(`[data-compact-tools] ${selector}`);
    await resize(wide);
    await expect(overflow).toHaveCount(0);
    await expect(tool).toBeEnabled();
    await tool.focus();
    await expect(tool).toBeFocused();

    // A focused tool entering the closed More menu must transfer focus to its trigger.
    await resize(narrow);
    await expect(overflow).toHaveCount(1);
    await expect(tool).toBeHidden();
    await expect(localMore).toBeFocused();
    await expect(localMore).toHaveAttribute('aria-expanded', 'false');

    // Widening while focus is on More must not steal it.
    await resize(wide);
    await expect(overflow).toHaveCount(0);
    await expect(tool).toBeVisible();
    await expect(localMore).toBeFocused();

    // An exposed control keeps focus when widening from the open menu.
    await resize(narrow);
    await expect(overflow).toHaveCount(1);
    await localMore.click();
    await tool.focus();
    await expect(tool).toBeFocused();
    await resize(wide);
    await expect(overflow).toHaveCount(0);
    await expect(tool).toBeFocused();
    await expect(localMenu).toBeHidden();

    // Open More without moving focus off the toolbar button about to overflow.
    await localMore.evaluate(button => { if (button instanceof HTMLButtonElement) button.click(); });
    await resize(narrow);
    await expect(overflow).toHaveCount(1);
    await expect(tool).toBeFocused();
    await expect(localMenu).toBeVisible();
    await expect(tool).toBeEnabled();
    await expect(undo).toBeDisabled();
    await local.keyboard.press('Escape');
    await expect(localMenu).toBeHidden();
    await expect(localMore).toBeFocused();
  }
  const draw = local.getByRole('button', { name: 'Draw area', exact: true });
  await localMore.click();
  await draw.focus();
  await local.keyboard.press('Enter');
  await expect(localMenu).toBeHidden();
  await expect(localMore).toBeFocused();
  await expect(local.locator('[data-area-tool]')).toHaveAttribute('aria-pressed', 'true');

  // On the primary toolbar, Draw area still keeps its own focus.
  await resize(460);
  await draw.click();
  await expect(draw).toHaveAttribute('aria-pressed', 'false');
  await expect(draw).toBeFocused();
  assert.deepEqual(unexpected, [], 'local map uses only intercepted REST fixtures');
  process.stdout.write('Toolbar and shortcuts fit 320–1080px; zoom and Draw area preserve focus across both overflow boundaries.\n');
} finally {
  await browser?.close();
  await server.close();
}

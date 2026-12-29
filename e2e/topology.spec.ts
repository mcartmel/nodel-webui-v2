import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import { PNG } from 'pngjs';

test.use({ serviceWorkers: 'block' });

type InventoryMode = 'empty' | 'failed' | 'pending';
type MockOptions = {
  inventory?: InventoryMode;
  localNodes?: Record<string, { name: string }>;
  gateOwnerRead?: string;
  deferAssets?: string[];
  emptyStylesheetOnce?: string;
};
type KonvaWindow = Window & { Konva?: { stages: Konva.Stage[] } };

async function installLoopbackMocks(page: Page, options: MockOptions = {}) {
  const inventory = options.inventory ?? 'empty';
  const requests: Array<{ pathname: string; discovery?: 'topology' | 'network' }> = [];
  const assetCalls = new Map<string, number>();
  const gates = new Map<string, { open: () => void; wait: Promise<void> }>();
  let emptyStylesheetOnce = options.emptyStylesheetOnce;
  const ownerPath = `/nodes/${options.gateOwnerRead}/REST/remote`;

  const gate = (key: string) => {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    gates.set(key, { open, wait });
  };
  if (inventory === 'pending') gate('inventory');
  if (options.gateOwnerRead) gate('owner-read');
  for (const asset of options.deferAssets ?? []) gate(asset);

  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      await route.abort();
      return;
    }

    const pathname = url.pathname;
    if (/\/REST(?:\/|$)/.test(pathname)) {
      if (/\/REST\/nodeURLs$/.test(pathname)) {
        // Topology always requests the bulk inventory with an empty filter.
        // Tests that activate Network use a distinct nonempty filter.
        const { filter } = route.request().postDataJSON() as { filter: string };
        const discovery = filter === '' ? 'topology' : 'network';
        requests.push({ pathname, discovery });
        if (discovery === 'network') {
          const address = new URL('/nodes/MapOwner/', url).href;
          await route.fulfill({ json: filter === 'MapOwner' ? [{ node: 'MapOwner', address }] : [] });
          return;
        }
        await gates.get('inventory')?.wait;
        if (inventory === 'failed') {
          await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"loopback fixture unavailable"}' });
        } else {
          await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
        }
        return;
      }
      requests.push({ pathname });
      if (/\/REST\/remote$/.test(pathname)) {
        if (pathname === ownerPath) await gates.get('owner-read')?.wait;
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{"actions":{},"events":{}}' });
        return;
      }
      if (/\/REST\/?$/.test(pathname)) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ nodes: options.localNodes ?? {} })
        });
        return;
      }
      if (/\/REST\/nodeURLsForNode$/.test(pathname)) {
        await route.fulfill({ json: [] });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }

    const match = pathname.match(/\/(topology-(?:shell|map)|preview-session)-[^/]+\.(js|css)$/);
    const assetName = match ? `${match[1]}.${match[2]}` : undefined;
    if (assetName) {
      assetCalls.set(assetName, (assetCalls.get(assetName) ?? 0) + 1);
      if (assetName === emptyStylesheetOnce) {
        emptyStylesheetOnce = undefined;
        await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
        return;
      }
      await gates.get(assetName)?.wait;
    }
    await route.continue();
  });

  return {
    release(key: string) { gates.get(key)?.open(); },
    inventoryCalls() { return requests.filter(request => request.discovery === 'topology').length; },
    networkSearches() { return requests.filter(request => request.discovery === 'network').length; },
    localReads() { return requests.filter(request => request.pathname === '/REST').length; },
    ownerReads() { return requests.filter(request => request.pathname === ownerPath).length; },
    assetCount(name: string) { return assetCalls.get(name) ?? 0; }
  };
}

async function controlScanClock(page: Page) {
  await page.clock.install({ time: new Date(0) });
  await page.clock.pauseAt(new Date(10_000));
  // Give the real scheduler and renderer frame turns, but never advance to
  // their 3s request deadline while checking a deliberately unfinished scan.
  let elapsed = 0;
  return (ready: () => boolean | Promise<boolean>) => expect.poll(async () => {
    if (elapsed < 2_000) {
      await page.clock.runFor(32);
      elapsed += 32;
    }
    return ready();
  }, { intervals: [50] }).toBe(true);
}

function topologyStage(page: Page) {
  return page.evaluateHandle(() => {
    const konva = (window as KonvaWindow).Konva;
    return konva?.stages.find(stage => stage.container().closest('nodel-topology'));
  });
}

function readCamera(stage: Konva.Stage | undefined) {
  return stage && { ...stage.position(), scale: stage.scaleX() };
}

async function openTopology(page: Page, deepLink = '#Topology') {
  await page.goto(`/nodes.html${deepLink}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('nodel-app')).toHaveAttribute('data-nodel-app', 'true');
  const topologyPage = page.locator('nodel-page[data-page-id="Topology"]');
  await expect(topologyPage).toHaveAttribute('active', '');
  return topologyPage;
}

async function waitForSettledEmptyMap(topology: ReturnType<Page['locator']>) {
  const status = topology.locator('[data-topology-status]');
  await expect(status).toBeVisible();
  await expect(status).toHaveText('No nodes found');
}

test.describe('built host topology activation', () => {
  test('keeps mobile page-tab keyboard focus inside the scroll container', async ({ page }) => {
    await installLoopbackMocks(page);
    for (const width of [390, 300]) {
      await page.setViewportSize({ width, height: 844 });
      // Use a fresh document for each width so focus starts outside the toolbar.
      await page.goto(`/nodes.html?focus-check=${width}#Locals`, { waitUntil: 'domcontentloaded' });
      const tabs = page.getByRole('navigation', { name: 'Page navigation' }).locator('[data-nav-page-id]');
      await expect(tabs).toHaveText(['Locals', 'Network', 'Topology', 'Diagnostics']);
      const rows = new Set<number>();

      // Reach the first tab via the keyboard, allowing for the host icon link.
      for (let step = 0; step < 3 && !await tabs.first().evaluate(tab => tab === document.activeElement); step++) {
        await page.keyboard.press('Tab');
      }
      for (const [index, tab] of (await tabs.all()).entries()) {
        if (index > 0) await page.keyboard.press('Tab');
        await expect(tab).toBeFocused();
        const focus = await tab.evaluate(element => {
          const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(element);
          const bounds = element.getBoundingClientRect();
          const clip = element.parentElement!.getBoundingClientRect();
          const extent = Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset);
          return {
            visible: element.matches(':focus-visible'),
            outlineStyle,
            outlineWidth: Number.parseFloat(outlineWidth),
            row: bounds.top,
            contained: bounds.left - extent >= clip.left && bounds.top - extent >= clip.top &&
              bounds.right + extent <= clip.right && bounds.bottom + extent <= clip.bottom
          };
        });
        expect(focus.visible).toBe(true);
        const focusLabel = `${await tab.textContent()} focus outline at ${width}px`;
        expect(focus.contained, focusLabel).toBe(true);
        expect(focus.outlineStyle).toBe('solid');
        expect(focus.outlineWidth).toBeGreaterThanOrEqual(2);
        const { data, width: imageWidth, height } = PNG.sync.read(await tab.screenshot({ scale: 'css' }));
        const luminanceAt = (x: number, y: number) => {
          const i = (y * imageWidth + x) * 4;
          const linear = (color: number) => color <= 0.04045 ? color / 12.92 : ((color + 0.055) / 1.055) ** 2.4;
          return 0.2126 * linear(data[i]! / 255) + 0.7152 * linear(data[i + 1]! / 255) + 0.0722 * linear(data[i + 2]! / 255);
        };
        // Sample the painted top and left edges, including the formerly clipped sides.
        const midX = Math.floor(imageWidth / 2);
        const midY = Math.floor(height / 2);
        for (const [edge, fill] of [[luminanceAt(midX, 2), luminanceAt(midX, 7)], [luminanceAt(2, midY), luminanceAt(6, midY)]] as const) {
          expect((Math.max(edge, fill) + 0.05) / (Math.min(edge, fill) + 0.05), focusLabel).toBeGreaterThanOrEqual(3);
        }
        rows.add(focus.row);
      }
      expect(rows.size).toBe(width === 390 ? 1 : 2);
    }
  });

  test('defers inactive work, gates CSS and JS, and resumes an interrupted scan', async ({ page }) => {
    const until = await controlScanClock(page);
    const mock = await installLoopbackMocks(page, {
      inventory: 'pending',
      deferAssets: ['topology-shell.js', 'topology-map.css']
    });
    const topology = page.locator('nodel-page[data-page-id="Topology"]');

    await page.goto('/nodes.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-app')).toHaveAttribute('data-nodel-app', 'true');
    await expect(page.locator('nodel-page[active]')).toHaveAttribute('data-page-id', 'Locals');
    await expect(page.locator('nodel-topology .experiment-shell')).toHaveCount(0);
    await expect(page.locator('link[data-topology-stylesheet]')).toHaveCount(0);
    expect(mock.assetCount('topology-shell.js')).toBe(0);
    expect(mock.assetCount('topology-map.css')).toBe(0);
    expect(mock.inventoryCalls()).toBe(0);

    await page.locator('nodel-toolbar [data-nav-page-id="Topology"]').click();
    await until(() => mock.assetCount('topology-shell.js') === 1 && mock.assetCount('topology-map.css') === 1);
    await expect(topology.locator('.experiment-shell')).toHaveCount(0);

    const toolbar = page.locator('nodel-toolbar');
    await toolbar.locator('[data-nav-page-id="Locals"]').click();
    await expect(page.locator('nodel-page[data-page-id="Locals"]')).toHaveAttribute('active', '');
    expect(mock.inventoryCalls()).toBe(0);
    const shellResponse = page.waitForResponse(/\/topology-shell-[^/]+\.js$/);
    mock.release('topology-shell.js');
    expect((await shellResponse).ok()).toBe(true);
    await expect(topology.locator('.experiment-shell')).toHaveCount(0);

    await toolbar.locator('[data-nav-page-id="Topology"]').click();
    await expect(topology.locator('[data-topology-host-status]')).toBeVisible();
    await expect(topology.locator('.experiment-shell')).toHaveCount(0);
    mock.release('topology-map.css');
    await expect(topology.locator('.experiment-shell')).toBeVisible();
    await until(() => mock.inventoryCalls() === 1);

    await toolbar.locator('[data-nav-page-id="Locals"]').click();
    await expect(page.locator('nodel-page[data-page-id="Locals"]')).toHaveAttribute('active', '');
    await toolbar.locator('[data-nav-page-id="Topology"]').click();
    await expect(topology).toHaveAttribute('active', '');
    expect(mock.inventoryCalls()).toBe(1);
    mock.release('inventory');
    await until(async () => /No nodes found/.test(await topology.locator('[data-topology-status]').textContent() ?? ''));
    await waitForSettledEmptyMap(topology);
    expect(mock.inventoryCalls()).toBe(1);
  });

  test('retains the populated map, inspector, selection and camera through Back/Forward during owner work', async ({ page }) => {
    const until = await controlScanClock(page);
    const mock = await installLoopbackMocks(page, {
      localNodes: { MapOwner: { name: 'MapOwner' } },
      gateOwnerRead: 'MapOwner'
    });
    await page.goto('/nodes.html?filter=MapOwner#Network', { waitUntil: 'domcontentloaded' });
    const network = page.locator('nodel-page[data-page-id="Network"]');
    const filter = network.locator('.nodel-node-list-filter');
    const networkTotal = network.locator('.nodel-node-list-total');
    const networkOwner = network.locator('.nodel-node-list-items').getByText('MapOwner', { exact: true });
    await expect(networkOwner).toBeVisible();
    await expect(networkTotal).toHaveText('1 node');
    expect(mock.networkSearches()).toBe(1);
    expect(mock.inventoryCalls()).toBe(0);

    // Toolbar navigation replaces the hash. Add a real same-document history
    // entry so Back and Forward exercise both activation directions.
    const networkTab = page.locator('nodel-toolbar [data-nav-page-id="Network"]');
    await page.evaluate(() => { window.location.hash = '#Topology'; });
    const topology = page.locator('nodel-page[data-page-id="Topology"]');
    const shell = topology.locator('.experiment-shell');
    const stage = shell.locator('.canvas-stage');
    const scrim = shell.locator('[data-topology-scrim]');
    await expect(topology).toHaveAttribute('active', '');
    const cardPosition = () => page.evaluate(() => {
      const konva = (window as KonvaWindow).Konva;
      const stage = konva?.stages.find(stage => stage.container().closest('nodel-topology'));
      const card = stage?.find<Konva.Group>('.topology-card').find(group =>
        group.find<Konva.Text>('Text').some(text => text.text() === 'MapOwner'));
      if (!stage || !card) return;
      const { x, y, width } = card.getClientRect();
      const position = { x: x + width / 2, y: y + 24 * stage.scaleY() };
      return stage.getIntersection(position)?.findAncestor('.topology-card') === card ? position : undefined;
    });
    await until(async () => mock.ownerReads() === 1 && !!await cardPosition() && await scrim.isHidden());
    await expect(stage).toBeVisible();
    const activeScan = shell.locator('[data-topology-accessible-summary]');
    await expect(activeScan).toContainText('1 queued');
    expect(mock.inventoryCalls()).toBe(1);

    await shell.getByRole('button', { name: 'Select tool' }).click();
    const position = await cardPosition();
    expect(position).toBeDefined();
    await stage.click({ position: position! });
    const selectionStatus = shell.locator('[data-selection-status]');
    await expect(selectionStatus).toHaveText('1 node selected');

    const originalStage = await topologyStage(page);
    const initialCamera = await originalStage.evaluate(readCamera);
    expect(initialCamera).toBeDefined();
    const zoomIn = shell.getByRole('button', { name: 'Zoom in' });
    if (!await zoomIn.isVisible()) await shell.getByRole('button', { name: 'More', exact: true }).click();
    await zoomIn.click();
    await until(async () => (await originalStage.evaluate(readCamera))!.scale > initialCamera!.scale);
    const zoomedCamera = await originalStage.evaluate(readCamera);
    await stage.press('p');
    const inspector = shell.getByRole('dialog', { name: /MapOwner/ });
    await expect(inspector).toBeVisible();
    expect(mock.networkSearches()).toBe(1);

    await networkTab.focus();
    await page.goBack();
    await expect(page).toHaveURL(/\?filter=MapOwner#Network$/);
    await expect(network).toHaveAttribute('active', '');
    await expect(topology.locator('nodel-topology')).toHaveAttribute('inert', '');
    await expect(stage).toBeHidden();
    await expect(networkTab).toBeFocused();
    await expect(filter).toHaveValue('MapOwner');
    await expect(networkOwner).toBeVisible();
    await expect(networkTotal).toHaveText('1 node');
    // Network refreshes its own filtered list on reactivation. This is not
    // another topology bulk inventory or a retry of the hidden owner read.
    await until(() => mock.networkSearches() === 2);
    expect(mock.ownerReads()).toBe(1);

    await page.goForward();
    await expect(page).toHaveURL(/\?filter=MapOwner#Topology$/);
    await expect(topology).toHaveAttribute('active', '');
    await expect(networkTab).toBeFocused();
    const expectRetainedView = async () => {
      await expect(shell).toHaveCount(1);
      await expect(stage).toBeVisible();
      await expect(selectionStatus).toHaveText('1 node selected');
      await expect(inspector).toBeVisible();
      await expect(scrim).toBeHidden();
      const result = await originalStage.evaluate((original, expected) => {
        const konva = (window as KonvaWindow).Konva;
        return konva?.stages.length === 1 && konva.stages[0] === original && expected !== undefined &&
          original?.x() === expected.x && original.y() === expected.y && original.scaleX() === expected.scale;
      }, zoomedCamera);
      expect(result, 'retained stage identity and camera').toBe(true);
    };
    await expectRetainedView();
    await until(() => mock.ownerReads() === 2);
    await expect(activeScan).toContainText('1 queued');

    mock.release('owner-read');
    await until(async () => /1 complete.*0 queued.*scheduler settled/.test(await activeScan.textContent() ?? ''));
    await expectRetainedView();
    expect(mock.inventoryCalls()).toBe(1);
    expect(mock.ownerReads()).toBe(2);
    expect(mock.networkSearches()).toBe(2);
  });

  test('uses real mocked inventory for a synthetic-looking deep link and keeps Locals separate', async ({ page }) => {
    const mock = await installLoopbackMocks(page);
    const topology = await openTopology(page, '?source=synthetic&nodes=450#Topology');
    await waitForSettledEmptyMap(topology);
    await expect(topology).not.toContainText('450');
    expect(mock.inventoryCalls()).toBe(1);
    expect(new URL(page.url()).search).toBe('?source=synthetic&nodes=450');

    const priorLocalReads = mock.localReads();
    await page.locator('nodel-toolbar [data-nav-page-id="Locals"]').click();
    const locals = page.locator('nodel-page[data-page-id="Locals"]');
    await expect(locals).toHaveAttribute('active', '');
    await expect(locals.getByText('No nodes available.', { exact: true })).toBeVisible();
    expect(mock.localReads()).toBeGreaterThan(priorLocalReads);
    await page.locator('nodel-toolbar [data-nav-page-id="Topology"]').click();
    await expect(topology).toHaveAttribute('active', '');
    await waitForSettledEmptyMap(topology);
    expect(mock.inventoryCalls()).toBe(1);
  });

  test('shows failed HTTP inventory as incomplete coverage, not confirmed empty', async ({ page }) => {
    const mock = await installLoopbackMocks(page, { inventory: 'failed' });
    const topology = await openTopology(page);
    const status = topology.locator('[data-topology-status]');
    await expect(status).toBeVisible();
    await expect(status).toHaveText('No nodes found · coverage incomplete');
    await expect(topology.locator('[data-topology-accessible-summary]')).toContainText('HTTP inventory failed');
    expect(mock.inventoryCalls()).toBe(1);
  });

  test('rejects a 200-empty stylesheet and retries into one visible host', async ({ page }) => {
    const mock = await installLoopbackMocks(page, { emptyStylesheetOnce: 'topology-map.css' });
    const topology = await openTopology(page);
    await expect(topology.getByRole('button', { name: 'Reload page' })).toBeVisible();
    const retry = topology.getByRole('button', { name: 'Retry' });
    await expect(retry).toBeVisible();
    expect(mock.assetCount('topology-map.css')).toBe(1);
    await expect(topology.locator('.experiment-shell')).toHaveCount(0);
    await retry.click();
    await expect(topology.locator('[data-topology-host-status]')).toBeHidden();
    await waitForSettledEmptyMap(topology);
    await expect(topology.locator('.experiment-shell')).toHaveCount(1);
    await expect(topology.locator('.experiment-shell')).toBeVisible();
    await expect(page.locator('link[data-topology-stylesheet]')).toHaveCount(1);
    expect(mock.assetCount('topology-map.css')).toBe(2);
  });
});

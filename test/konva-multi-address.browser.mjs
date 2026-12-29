// Standalone phase-1 regression harness; intentionally not part of the suite.
// Run with `node test/konva-multi-address.browser.mjs`. All remote hosts are intercepted.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- Playwright/Konva browser fixture objects */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-multi-address-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;

const addresses = ['http://address-01.invalid', 'http://address-02.invalid', 'http://address-03.invalid', 'http://address-04.invalid'];

async function runFixture(origin, { multiAddress, remembered = false }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [], inventoryReads = [], remoteReads = [], successfulReads = [], hostChecks = [], localOwnerReads = [], healthReads = [], popupEvents = [];
  let exactLookupReads = 0;
  const readCounts = () => ({ inventory: inventoryReads.length, exactLookups: exactLookupReads,
    bindings: remoteReads.length + localOwnerReads.length });
  let comparison = 'third-only';
  page.on('pageerror', error => errors.push(error.message));
  page.on('popup', popup => popupEvents.push(popup));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === '/nodes.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Intercepted Network search</title>' });
      if (!url.pathname.includes('/REST')) return route.continue();
      if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { Peer: {} } } });
      if (url.pathname === '/REST/nodeURLs') {
        inventoryReads.push(request.method());
        const routes = multiAddress ? addresses.slice(0, 3) : [addresses[0]];
        return route.fulfill({ json: routes.map(address => ({ node: 'Owner', address: `${address}/nodes/Owner/` })) });
      }
      if (url.pathname === '/REST/nodeURLsForNode') {
        exactLookupReads++;
        return route.fulfill({ json: [] });
      }
      if (/^\/nodes\/(?:Owner|Peer)\/REST\/remote$/.test(url.pathname) && request.method() === 'GET') {
        localOwnerReads.push(url.pathname);
        return route.fulfill({ json: { actions: {}, events: {} } });
      }
      if (/^\/nodes\/(?:Owner|Peer)\/REST\/remote\/schema$/.test(url.pathname) && request.method() === 'GET') return route.fulfill({ status: 404 });
      errors.push(`Unexpected loopback REST request ${request.method()} ${url.pathname}`);
      return route.abort();
    }
    const addressIndex = addresses.indexOf(url.origin);
    if (addressIndex >= 0 && url.pathname === '/nodes/Owner/' && request.method() === 'GET') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Owner address fixture</title>' });
    }
    if (addressIndex >= 0 && url.pathname === '/REST' && request.method() === 'GET') {
      hostChecks.push(url.origin);
      const selectedAddressIndex = multiAddress ? (comparison === 'failover' ? 0 : 2) : 0;
      if (addressIndex === selectedAddressIndex) return route.fulfill({ status: 200, json: { nodes: {} } });
      return route.abort('failed');
    }
    if (addressIndex >= 0 && url.pathname === '/nodes/Owner/REST/remote/schema' && request.method() === 'GET') {
      return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': origin } });
    }
    if (addressIndex >= 0 && /^\/nodes\/Owner\/REST\/(?:remote|remoteActions|remoteEvents)$/.test(url.pathname) && request.method() === 'GET') {
      if (url.pathname.endsWith('/remoteActions') || url.pathname.endsWith('/remoteEvents')) {
        healthReads.push(url.origin);
        return route.fulfill({ json: url.pathname.endsWith('/remoteActions') ? { InterfaceProbe: {
          name: 'InterfaceProbe', node: 'Peer', action: 'Run', bindingState: 'Wired', bindingStateSeqNum: 1,
          bindingStateTimestamp: new Date().toISOString()
        } } : {} });
      }
      remoteReads.push(url.origin);
      // Configurations are independently served from each advertised address.
      // Initial discovery is third-only; later comparison phases exercise agreement,
      // conflict/recovery, and failover away from the previously selected address.
      const configReadable = !multiAddress || (comparison === 'third-only' ? addressIndex === 2 :
        comparison === 'failover' ? addressIndex < 2 : true);
      if (configReadable) {
        successfulReads.push(url.origin);
        const conflict = comparison === 'conflict' && addressIndex === 1;
        return route.fulfill({ json: { actions: { InterfaceProbe: { node: conflict ? 'OtherPeer' : 'Peer', action: 'Run' } }, events: {} } });
      }
      return route.abort('failed');
    }
    errors.push(`Unexpected or unmocked request ${request.method()} ${url.href}`);
    return route.abort();
  });

  try {
    await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}&health=on`);
    const summary = page.locator('[data-fixture-summary]');
    await expect(summary).toContainText('inventory coverage complete', { timeout: 12000 });
    await expect.poll(() => inventoryReads.length).toBeGreaterThanOrEqual(1);
    // Inventory can be complete while owner reads and their scene patches are still pending.
    await expect(summary).toContainText('scheduler settled', { timeout: 12000 });
    const probeWire = () => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-wire')
      .filter(wire => wire.getAttr('bindingAlias') === 'InterfaceProbe')
      .map(wire => Boolean(wire.getAttr('historical'))) ?? []);
    const phaseEvidence = [];
    if (multiAddress) {
      phaseEvidence.push({ phase: 'third-only startup', successfulReads: [...new Set(successfulReads)].sort(), wire: await probeWire() });
    } else {
      await expect.poll(probeWire, { timeout: 8000 }).toEqual([false]);
    }
    const startupReadCount = remoteReads.length + localOwnerReads.length;

    // Explicit manual refresh exercises startup handoff while all routes agree.
    await page.locator('[data-discovery-toggle]').click();
    const refresh = page.locator('[data-discovery-panel] [data-refresh-topology]');
    await expect(refresh).toBeEnabled();
    const beforeHandoff = inventoryReads.length;
    const successCountBeforeHandoff = successfulReads.length;
    comparison = 'agree';
    await refresh.click();
    await expect.poll(() => inventoryReads.length).toBe(beforeHandoff + 1);
    // After the new inventory starts, refresh re-enables only after the final patch is applied.
    await expect(refresh).toBeEnabled();
    if (multiAddress) {
      phaseEvidence.push({ phase: 'agreeing refresh', successfulReads: [...new Set(successfulReads.slice(successCountBeforeHandoff))].sort(), wire: await probeWire() });
    } else {
      await expect.poll(probeWire, { timeout: 8000 }).toEqual([false]);
    }
    const handoffReadCount = remoteReads.length + localOwnerReads.length;

    if (multiAddress) {
      for (const state of ['conflict', 'recovery', 'failover']) {
        comparison = state;
        const before = inventoryReads.length, successfulBefore = successfulReads.length;
        await refresh.click();
        await expect.poll(() => inventoryReads.length).toBe(before + 1);
        await expect(refresh).toBeEnabled();
        phaseEvidence.push({ phase: state, successfulReads: [...new Set(successfulReads.slice(successfulBefore))].sort(), wire: await probeWire() });
      }
    }
    const readsByAddress = Object.fromEntries(addresses.map(address => [address, remoteReads.filter(value => value === address).length]));
    assert.deepEqual(errors, []);
    if (!multiAddress) {
      assert.equal(readsByAddress[addresses[0]], inventoryReads.length,
        `single advertised route has one physical owner GET per inventory: ${JSON.stringify({ inventoryReads, remoteReads, localOwnerReads })}`);
      assert.ok(handoffReadCount > startupReadCount, 'manual refresh handoff performs additional owner reads');
      return { inventory: inventoryReads.length, ownerGets: remoteReads.length + localOwnerReads.length, hostChecks: hostChecks.length, readsByAddress };
    }

    assert.deepEqual(phaseEvidence.slice(0, 2), [
      { phase: 'third-only startup', successfulReads: [addresses[2]], wire: [false] },
      { phase: 'agreeing refresh', successfulReads: [addresses[0], addresses[1], addresses[2]], wire: [false] }
    ],
      `every phase must GET its exact successful advertised address and retain the current nonhistorical wire; observed ${JSON.stringify({ inventory: inventoryReads.length, hostChecks, remoteReads, phaseEvidence })}`);
    assert.deepEqual(phaseEvidence.slice(2), [
      { phase: 'conflict', successfulReads: [addresses[0], addresses[1], addresses[2]], wire: [true] },
      { phase: 'recovery', successfulReads: [addresses[0], addresses[1], addresses[2]], wire: [false] },
      { phase: 'failover', successfulReads: [addresses[0], addresses[1]], wire: [false] }
    ], `conflict must quarantine then recover, and targeted failover must leave the failed route: ${JSON.stringify(phaseEvidence)}`);

    // Use real canvas gestures after the final selected route is stable. Geometry
    // and request counts are sampled across all three navigation surfaces.
    const ownerCount = () => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-card')
      .filter(card => card.find('Text').some(text => text.text() === 'Owner')).length ?? 0);
    const cardPoint = () => page.waitForFunction(() => {
      const scene = window.Konva?.stages[0];
      const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      if (!scene || !card) return;
      const rect = scene.getContent().getBoundingClientRect();
      const p = card.getAbsoluteTransform().point({ x: 80, y: 42 });
      return { x: rect.left + p.x, y: rect.top + p.y };
    }).then(handle => handle.jsonValue());
    const titlePoint = () => page.waitForFunction(() => {
      const scene = window.Konva?.stages[0];
      const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      const title = card?.find('Text').find(text => text.text() === 'Owner');
      if (!scene || !card || !title) return;
      const rect = scene.getContent().getBoundingClientRect();
      const p = card.getAbsoluteTransform().point({ x: title.x() + title.getTextWidth() / 2, y: title.y() + title.height() / 2 });
      return { x: rect.left + p.x, y: rect.top + p.y };
    }).then(handle => handle.jsonValue());
    const hostPoint = () => page.waitForFunction(() => {
      const scene = window.Konva?.stages[0];
      const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      const glyph = card?.find(node => node.name().startsWith('host-location-') && node.isVisible())[0];
      if (!scene || !card || !glyph) return;
      const bounds = glyph.getClientRect({ relativeTo: card });
      const p = card.getAbsoluteTransform().point({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
      const rect = scene.getContent().getBoundingClientRect();
      return { x: rect.left + p.x, y: rect.top + p.y };
    }).then(handle => handle.jsonValue());
    await expect.poll(ownerCount).toBe(1);
    const geometry = await page.evaluate(() => {
      const scene = window.Konva.stages[0];
      const card = scene.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      const bounds = card.getClientRect({ relativeTo: scene });
      return [bounds.x, bounds.y, bounds.width, bounds.height];
    });
    await page.locator('[data-canvas-tool="select"]').click();
    const initialOwnerPoint = await cardPoint();
    await page.mouse.click(initialOwnerPoint.x, initialOwnerPoint.y);
    const initialInspector = page.locator('#topology-binding-chooser');
    await initialInspector.getByRole('button', { name: 'Node menu' }).click();
    const beforeFailoverHealthRefresh = remoteReads.length;
    await initialInspector.getByRole('button', { name: 'Refresh bindings', exact: true }).click();
    await expect.poll(() => remoteReads.length).toBeGreaterThan(beforeFailoverHealthRefresh);
    await expect.poll(() => healthReads.includes(addresses[0])).toBe(true);
    const diagnostics = initialInspector.locator('.canvas-binding-diagnostics-status');
    await expect(initialInspector.locator('.canvas-binding-diagnostics-label')).toHaveText('Present');
    await expect(initialInspector.locator('.canvas-binding-diagnostics-coverage')).toHaveText('1/1 sampled');
    await expect(diagnostics).not.toContainText('Latest reported reason:');
    await expect(initialInspector.locator('nodel-collapse.canvas-binding-details')).toHaveAttribute('label', 'Details');
    await expect(diagnostics).toHaveAttribute('data-state', 'present');
    await initialInspector.getByRole('button', { name: 'Close', exact: true }).click();
    const clickReadCounts = readCounts();
    await page.locator('[data-canvas-tool="pan"]').click();
    const title = await titlePoint();
    const titlePopupWait = page.waitForEvent('popup');
    await page.mouse.click(title.x, title.y);
    const titlePopup = await titlePopupWait;
    await expect(titlePopup).toHaveTitle('Owner address fixture');
    assert.equal(new URL(titlePopup.url()).origin, addresses[0], 'title navigation must use the selected failover address');
    await titlePopup.close();
    const host = await hostPoint();
    const hostPopupWait = page.waitForEvent('popup');
    await page.mouse.click(host.x, host.y);
    const hostPopup = await hostPopupWait;
    await expect(hostPopup).toHaveTitle('Owner address fixture');
    assert.equal(new URL(hostPopup.url()).origin, addresses[0], 'host navigation must use the selected failover address');
    await hostPopup.close();
    await page.locator('[data-canvas-tool="select"]').click();
    const owner = await cardPoint();
    await page.mouse.click(owner.x, owner.y);
    const inspector = page.locator('#topology-binding-chooser');
    await expect(inspector).toBeVisible();
    const bindingRow = inspector.getByRole('button', { name: /Action call: Owner, InterfaceProbe/ });
    await expect(bindingRow).toBeVisible();
    await bindingRow.click();
    await expect(inspector.getByRole('heading', { name: 'Binding details', exact: true })).toBeVisible();
    const wiringStatus = inspector.locator('.canvas-binding-wiring-status');
    await expect(wiringStatus).toContainText('Last reported runtime state: Wired.');
    await expect(wiringStatus).toHaveAttribute('data-fault', 'false');
    assert.deepEqual(readCounts(), clickReadCounts, 'title, host and inspector clicks must not trigger discovery or binding reads');
    const failoverOwnerUrl = `${addresses[0]}/nodes/Owner/`;
    const inspectorLink = inspector.locator('.canvas-binding-endpoint a.canvas-binding-navigation[aria-label="Open Owner in new tab"]');
    await expect(inspectorLink).toHaveCount(1);
    await expect(inspectorLink).toHaveAttribute('href', failoverOwnerUrl);
    const inspectorPopupWait = page.waitForEvent('popup');
    await inspectorLink.click();
    const inspectorPopup = await inspectorPopupWait;
    await expect(inspectorPopup).toHaveTitle('Owner address fixture');
    assert.equal(inspectorPopup.url(), failoverOwnerUrl, 'inspector navigation must use the selected failover address');
    await inspectorPopup.close();
    assert.deepEqual(readCounts(), clickReadCounts, 'physical inspector external link must not trigger discovery or binding reads');
    assert.ok(healthReads.length > 0 && healthReads.every(address => address === addresses[2] || address === addresses[0]),
      `health must use a route confirmed by a complete configuration comparison: ${healthReads.join(', ')}`);
    assert.ok(healthReads.includes(addresses[2]), 'initial health must be read through the third-only selected route');
    assert.ok(healthReads.includes(addresses[0]), 'health must be re-read through the selected failover route');
    await expect.poll(ownerCount).toBe(1);
    const geometryAfter = await page.evaluate(() => {
      const scene = window.Konva.stages[0];
      const card = scene.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      const bounds = card.getClientRect({ relativeTo: scene });
      return [bounds.x, bounds.y, bounds.width, bounds.height];
    });
    assert.deepEqual(geometryAfter, geometry, 'address selection and navigation must not move or resize the owner card');

    // A gesture that began with a direct route must be rejected if comparison
    // changes to conflict before release; later title activation uses Network.
    await inspector.getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('[data-canvas-tool="pan"]').click();
    const staleTitle = await titlePoint();
    await page.mouse.move(staleTitle.x, staleTitle.y);
    await page.mouse.down();
    assert.deepEqual(readCounts(), clickReadCounts, 'navigation before the explicit conflict refresh must not trigger discovery or binding reads');
    comparison = 'conflict';
    const beforeStaleRefresh = inventoryReads.length;
    await refresh.dispatchEvent('click');
    await expect.poll(() => inventoryReads.length).toBe(beforeStaleRefresh + 1);
    await expect(refresh).toBeEnabled();
    await expect.poll(probeWire).toEqual([true]);
    assert.equal(await ownerCount(), 1, 'conflict/recovery must not duplicate the owner card');
    const conflictGeometry = await page.evaluate(() => {
      const scene = window.Konva.stages[0];
      const card = scene.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
      const bounds = card.getClientRect({ relativeTo: scene });
      return [bounds.x, bounds.y, bounds.width, bounds.height];
    });
    assert.deepEqual(conflictGeometry, geometry, 'conflict quarantine must preserve owner geometry');
    const conflictReadCounts = readCounts();
    const popupCountBeforeStaleRelease = popupEvents.length;
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.equal(popupEvents.length, popupCountBeforeStaleRelease, 'stale pointer release must not open any popup');
    const fallbackPoint = await titlePoint();
    const fallbackPopupWait = page.waitForEvent('popup');
    await page.mouse.click(fallbackPoint.x, fallbackPoint.y);
    const fallbackPopup = await fallbackPopupWait;
    await expect(fallbackPopup).toHaveTitle('Intercepted Network search');
    assert.equal(new URL(fallbackPopup.url()).pathname, '/nodes.html');
    assert.equal(new URL(fallbackPopup.url()).searchParams.get('filter'), 'Owner');
    assert.equal(new URL(fallbackPopup.url()).hash, '#Network');
    await fallbackPopup.close();
    assert.deepEqual(readCounts(), { ...conflictReadCounts, inventory: clickReadCounts.inventory + 1 },
      'stale release and conflict fallback clicks must not trigger discovery or binding reads beyond the explicit conflict refresh');
    assert.deepEqual(errors, []);
    return { inventory: inventoryReads.length, ownerGets: remoteReads.length + localOwnerReads.length, hostChecks: hostChecks.length, readsByAddress };
  } finally {
    await context.close();
  }
}

async function runMixedInventoryRegression(origin) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [], inventoryReads = [], remoteRequests = [], unsafeRequests = [], popups = [];
  const alphaOrigin = 'http://clean-alpha.invalid';
  const betaOrigins = ['http://clean-beta-1.invalid', 'http://clean-beta-2.invalid'];
  const cleanOrigins = [alphaOrigin, ...betaOrigins];
  const rejectedOrigins = ['http://gamma-clean.invalid', 'http://gamma-unsafe.invalid'];
  page.on('pageerror', error => errors.push(error.message));
  page.on('popup', popup => popups.push(popup));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === '/nodes/Alpha/') return route.fulfill({ contentType: 'text/html', body: '<title>Alpha fixture</title>' });
      if (!url.pathname.includes('/REST')) return route.continue();
      if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { Local: {} } } });
      if (url.pathname === '/REST/nodeURLs') {
        inventoryReads.push(request.method());
        return route.fulfill({ json: [
          { node: 'Alpha', address: `${alphaOrigin}/nodes/Alpha/` },
          { node: 'Beta', address: `${betaOrigins[0]}/nodes/Beta/` },
          { node: 'Beta', address: `${betaOrigins[1]}/nodes/Beta/` },
          // Gamma has both a valid route and a host-mismatched route; reject the
          // owner as a whole and never request either advertised address.
          { node: 'Gamma', address: `${rejectedOrigins[0]}/nodes/Gamma/` },
          { node: 'Gamma', address: `${rejectedOrigins[1]}/nodes/Gamma/`, host: 'different-host.invalid' }
        ] });
      }
      if (url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (url.pathname === '/nodes/Alpha/REST/remote/schema' || url.pathname === '/nodes/Beta/REST/remote/schema') return route.fulfill({ status: 404 });
      if (url.pathname === '/nodes/Local/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
      if (url.pathname === '/nodes/Local/REST/remoteActions' || url.pathname === '/nodes/Local/REST/remoteEvents') {
        return route.fulfill({ json: {} });
      }
      errors.push(`Unexpected loopback REST request ${request.method()} ${url.pathname}`);
      return route.abort();
    }
    const remoteIndex = cleanOrigins.indexOf(url.origin);
    if (remoteIndex >= 0) {
      if (url.pathname === '/nodes/Alpha/' && request.method() === 'GET') {
        return route.fulfill({ contentType: 'text/html', body: '<title>Alpha fixture</title>' });
      }
      if (url.pathname === '/nodes/Alpha/REST/remote' && request.method() === 'GET') {
        remoteRequests.push(url.href);
        return route.fulfill({ json: { actions: { ConnectBeta: { node: 'Beta', action: 'Receive' } }, events: {} } });
      }
      if (url.pathname === '/nodes/Beta/REST/remote' && request.method() === 'GET') {
        remoteRequests.push(url.href);
        return route.fulfill({ json: { actions: { OpenAlpha: { node: 'Alpha', action: 'Receive' }, Receive: { node: 'Local', action: 'Receive' } }, events: {} } });
      }
      if (url.pathname === '/REST' && request.method() === 'GET') return route.fulfill({ json: { nodes: {} } });
    }
    if (url.hostname.endsWith('.invalid') && url.origin !== origin && remoteIndex < 0) {
      unsafeRequests.push(`${request.method()} ${url.href}`);
      return route.abort();
    }
    errors.push(`Unexpected or unmocked request ${request.method()} ${url.href}`);
    return route.abort();
  });

  try {
    await page.goto(`${origin}/topology-canvas.html?source=local&health=off&previewMs=0&rememberedMap=off`);
    const summary = page.locator('[data-fixture-summary]');
    await expect(summary).toContainText('HTTP inventory limited', { timeout: 12000 });
    await expect(summary).toContainText('scheduler settled', { timeout: 12000 });
    const cardNames = () => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-card')
      .flatMap(card => card.find('Text').map(text => text.text()).filter(text => text === 'Alpha' || text === 'Beta' || text === 'Local'))
      .filter((name, index, names) => names.indexOf(name) === index).sort() ?? []);
    await expect.poll(cardNames).toEqual(['Alpha', 'Beta', 'Local']);
    const assertCleanRouteReads = (reads, phase) => {
      assert.ok(reads.some(value => value.startsWith(`${alphaOrigin}/nodes/Alpha/REST/remote`)), `${phase}: Alpha single clean route was read`);
      for (const betaOrigin of betaOrigins) {
        assert.ok(reads.some(value => value.startsWith(`${betaOrigin}/nodes/Beta/REST/remote`)),
          `${phase}: Beta multi-address clean route ${betaOrigin} was read`);
      }
    };
    assertCleanRouteReads(remoteRequests, 'startup');
    const alphaWire = () => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-wire')
      .filter(wire => wire.getAttr('bindingAlias') === 'ConnectBeta').length ?? 0);
    await expect.poll(alphaWire).toBe(1);
    const alphaHref = await page.evaluate(() => {
      const card = window.Konva?.stages[0]?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Alpha'));
      return card?.find('Text').find(text => text.text() === 'Alpha')?.getAttr('navigationHref');
    });
    assert.equal(alphaHref, `${alphaOrigin}/nodes/Alpha/`, 'clean advertisement retains its safe navigation destination');
    assert.deepEqual(unsafeRequests, [], 'rejected Gamma routes are never fetched');

    // Exercise the public inspector link, not only the canvas model destination.
    await page.locator('[data-canvas-tool="select"]').click();
    const betaCardPoint = await page.waitForFunction(() => {
      const scene = window.Konva?.stages[0];
      const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Beta'));
      if (!scene || !card) return;
      const rect = scene.getContent().getBoundingClientRect();
      const p = card.getAbsoluteTransform().point({ x: 80, y: 42 });
      return { x: rect.left + p.x, y: rect.top + p.y };
    }).then(handle => handle.jsonValue());
    await page.mouse.click(betaCardPoint.x, betaCardPoint.y);
    const inspector = page.locator('#topology-binding-chooser');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('button', { name: /Action call: Beta, OpenAlpha/ }).click();
    const link = inspector.locator('.canvas-binding-navigation[aria-label="Open Alpha in new tab"]');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', `${alphaOrigin}/nodes/Alpha/`);

    const startupReadCount = remoteRequests.length;
    const refreshPanel = page.locator('[data-discovery-panel] [data-refresh-topology]');
    await page.locator('[data-discovery-toggle]').click();
    await expect(refreshPanel).toBeEnabled();
    const beforeRefresh = inventoryReads.length;
    await refreshPanel.click();
    await expect.poll(() => inventoryReads.length).toBe(beforeRefresh + 1);
    await expect(refreshPanel).toBeEnabled();
    await expect.poll(cardNames).toEqual(['Alpha', 'Beta', 'Local']);
    await expect.poll(alphaWire).toBe(1);
    const refreshedAlphaHref = await page.evaluate(() => {
      const card = window.Konva?.stages[0]?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Alpha'));
      return card?.find('Text').find(text => text.text() === 'Alpha')?.getAttr('navigationHref');
    });
    assert.equal(refreshedAlphaHref, `${alphaOrigin}/nodes/Alpha/`, 'manual refresh retains Alpha’s safe link');
    await expect(link).toHaveAttribute('href', `${alphaOrigin}/nodes/Alpha/`);
    assertCleanRouteReads(remoteRequests.slice(startupReadCount), 'manual refresh');
    assert.deepEqual(unsafeRequests, [], 'manual refresh also issues no Gamma route request');
    assert.deepEqual(errors, []);
    return { inventories: inventoryReads.length, cleanRemoteReads: remoteRequests.length, unsafeRequests: unsafeRequests.length };
  } finally {
    await context.close();
  }
}

try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const baseline = await runFixture(origin, { multiAddress: false });
  process.stdout.write(`single-route baseline: inventory POSTs=${baseline.inventory}, owner GETs=${baseline.ownerGets}, host /REST checks=${baseline.hostChecks}, by-address=${JSON.stringify(baseline.readsByAddress)}\n`);
  const multiAddress = await runFixture(origin, { multiAddress: true });
  process.stdout.write(`rememberedMap off: third-only → agreement → conflict/recovery → failover, with title/host/inspector navigation and health: inventory POSTs=${multiAddress.inventory}, owner GETs=${multiAddress.ownerGets}, host /REST checks=${multiAddress.hostChecks}, by-address=${JSON.stringify(multiAddress.readsByAddress)}\n`);
  const rememberedMultiAddress = await runFixture(origin, { multiAddress: true, remembered: true });
  process.stdout.write(`rememberedMap on: multi-address comparison and navigation passed (inventory POSTs=${rememberedMultiAddress.inventory}, owner GETs=${rememberedMultiAddress.ownerGets})\n`);
  const mixedInventory = await runMixedInventoryRegression(origin);
  process.stdout.write(`mixed inventory regression: clean Alpha/Beta + local card and wire retained, unsafe rows never requested across startup/refresh (inventory POSTs=${mixedInventory.inventories}, clean owner GETs=${mixedInventory.cleanRemoteReads}, unsafe requests=${mixedInventory.unsafeRequests})\n`);
} finally {
  await browser?.close();
  await server.close();
}

import { chromium, expect, test, type Page } from '@playwright/test';
import { createServer as createHttpServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer, type ViteDevServer } from 'vite';
import type * as Adapter from '../src/experiments/konva-canvas/remembered-map-adapter';
import type * as Model from '../src/experiments/konva-canvas/remembered-map-model';
import type * as Store from '../src/experiments/konva-canvas/remembered-map-store';
import type * as Writer from '../src/experiments/konva-canvas/remembered-map-writer';
import type * as ViewState from '../src/experiments/konva-canvas/remembered-view-state';
import type * as Lanes from '../src/experiments/konva-canvas/lane-reservations';
import type * as MoveScene from '../src/experiments/konva-canvas/main';
import type * as PortableCodec from '../src/experiments/konva-canvas/portable-layout-codec';

let vite: ViteDevServer;
let http: Server;
let origin: string;

declare global {
  interface Window {
    rememberedFixture: {
      store(pathname: string): Store.RememberedMapStore;
      writer(store: Store.RememberedMapStore, revision: number, source?: Writer.RememberedMapSource): Writer.RememberedMapWriter;
      rows: string;
      dbName: string;
    };
    rollbackIdbAudit: string[];
    listActualRollbackDatabases(): Promise<IDBDatabaseInfo[]>;
  }
}

test.beforeAll(async () => {
  vite = await createServer({
    configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, include: ['konva'] }, plugins: [{
      name: 'remembered-storage-only',
      configureServer(server) {
        server.middlewares.use('/remembered-fixture', (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end('<!doctype html><title>Remembered map storage fixture</title>');
        });
      }
    }]
  });
  http = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve); });
  const address = http.address();
  if (typeof address !== 'object' || !address) throw new Error('Expected Vite loopback address');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await Promise.all([vite.close(), new Promise<void>((resolve) => { http.close(() => resolve()); })]);
});

const TOPOLOGY = '/topology-canvas.html';
const LEGACY_KEY = `nodel.topology-canvas.layout.v1:${TOPOLOGY}`;
const OWNER = 'simple:owner', OLD = 'simple:oldpeer', NEW = 'simple:newpeer';

async function seedLegacyPin(page: Page, logicalKey: string, x: number, y: number) {
  await page.evaluate(({ storageKey, logicalKey, x, y }) => {
    const id = 'n-' + [...JSON.stringify(['node', logicalKey])].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, cards: [[id, x, y, true]], camera: { cx: 101, cy: 102, scale: 0.9 } }));
  }, { storageKey: LEGACY_KEY, logicalKey, x, y });
}

async function seedTopology(page: Page) {
  await navigate(page);
  const saved = await page.evaluate(async ({ pathname, owner, old, next }) => {
    const store = window.rememberedFixture.store(pathname);
    const { revision } = await store.read();
    const rows = [{ key: owner, name: 'Owner' }, { key: old, name: 'Old Peer' }, { key: next, name: 'New Peer' }];
    const assignments = [
      { ownerKey: owner, targetKey: old, kind: 'action' as const, alias: 'Power', endpoint: 'On' },
      { ownerKey: owner, targetKey: old, kind: 'event' as const, alias: 'Observe', endpoint: 'Ready' }
    ];
    return store.commit(revision!, {
      cards: new Map(rows.map(row => [row.key, { ...row, lastSeenAt: 1_700_000_000_000 }])),
      assignments: new Map(assignments.map(row => [JSON.stringify(['binding', owner, row.kind, `simple:${row.alias.toLowerCase()}`]), row])),
      positions: new Map(rows.map((row, i) => [row.key, { x: 30 + i * 365, y: 78, pinned: true }])),
      camera: { cx: 490, cy: 280, scale: 0.85 }
    });
  }, { pathname: TOPOLOGY, owner: OWNER, old: OLD, next: NEW });
  expect(saved.status).toBe('committed');
}

async function wireFixture(page: Page, options: { failInventory?: boolean; empty?: boolean; failedOwner?: boolean; mode?: 'retarget' | 'original' }) {
  let unlock!: () => void;
  const hold = new Promise<void>(resolve => { unlock = resolve; });
  const requests: string[] = [];
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    requests.push(`${method} ${pathname}`);
    await hold;
    if (pathname === '/REST') {
      await route.fulfill({ status: options.failInventory ? 503 : 200,
        json: { nodes: options.empty || options.failInventory ? {} : options.failedOwner ? { Owner: {}, Stranger: {} } : { Owner: {}, 'New Peer': {} } } });
    } else if (pathname === '/REST/nodeURLs') {
      await route.fulfill({ status: options.failInventory ? 503 : 200, json: [] });
    } else if (pathname === '/nodes/Owner/REST/remote') {
      const original = options.mode === 'original';
      await route.fulfill({ json: original ? { actions: { Power: { node: 'Old Peer', action: 'On' } }, events: { Observe: { node: 'Old Peer', event: 'Ready' } } }
        : { actions: { Power: { node: 'New Peer', action: 'Start' } } } });
    } else if (pathname === '/nodes/NewPeer/REST/remote') await route.fulfill({ json: {} });
    else if (pathname === '/nodes/Stranger/REST/remote') await route.fulfill({ status: 503, json: {} });
    else await route.fulfill({ status: 404, json: {} });
  });
  return { requests, unlock };
}

interface NativeShape {
  id(): string;
  x(): number;
  y(): number;
  text(): string;
  scaleX(): number;
  width(): number;
  height(): number;
  position(value: { x: number; y: number }): void;
  getAttr(name: string): unknown;
  find(selector: string): NativeShape[];
  fire(name: string, event: { evt: { button: number } }, bubble: boolean): void;
}

async function scene(page: Page) {
  return page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    return {
      cards: stage?.find('.topology-card').map(card => ({ id: card.id(), x: card.x(), y: card.y(), text: card.find('Text').map(text => text.text()),
        bins: card.find('.remove-saved-card').map(bin => bin.getAttr('accessibleDescription')) })) ?? [],
      wires: stage?.find('.topology-wire').map(wire => ({ id: wire.id(), kind: wire.getAttr('bindingKind'), owner: wire.getAttr('ownerId'),
        historical: wire.getAttr('historical') === true })) ?? [],
      camera: stage && [(stage.width() / 2 - stage.x()) / stage.scaleX(), (stage.height() / 2 - stage.y()) / stage.scaleX(), stage.scaleX()]
    };
  });
}

async function selectNative(page: Page, selector: string, id: string) {
  await page.evaluate(({ selector, id }) => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    stage?.find(selector).find(shape => shape.id() === id)?.fire('click', { evt: { button: 0 } }, true);
  }, { selector, id });
}

test('real-mode default reload paints and persists remembered map without an opt-in flag', async ({ page }) => {
  await seedTopology(page);
  await seedLegacyPin(page, OLD, -55, 100);
  const { requests, unlock } = await wireFixture(page, {});
  await page.goto(`${origin}${TOPOLOGY}?source=local`);
  try {
    await expect(page.locator('[data-topology-scrim]')).toBeHidden();
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    expect(requests).toContain('GET /REST');
    expect(requests.every(request => request === 'GET /REST' || request === 'POST /REST/nodeURLs')).toBe(true);
    const initial = await scene(page);
    expect(initial.cards).toHaveLength(3);
    expect(initial.wires).toHaveLength(2);
    const owner = initial.cards.find(card => card.text.includes('Owner'))!;
    const power = initial.wires.find(wire => wire.kind === 'action')!;
    expect(initial.wires.every(wire => wire.historical && wire.owner === owner.id)).toBe(true);
    await selectNative(page, '.topology-wire', power.id);
    await expect(page.locator('.canvas-failure')).toContainText(/last-known/i);
    unlock();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    const after = await scene(page);
    expect(after.camera).toEqual(initial.camera);
    expect(after.wires).toEqual([{ ...power, historical: false }]);
    expect(after.cards.find(card => card.id === owner.id)).toMatchObject({ x: owner.x, y: owner.y });
    const old = after.cards.find(card => card.text.includes('Old Peer'))!;
    expect(old.text).not.toContain('On');
    expect(old.text).not.toContain('Ready');
    expect(old.bins).toEqual(['Remove Old Peer from saved map']);
    expect([...requests].sort()).toEqual(['GET /REST', 'GET /nodes/NewPeer/REST/remote', 'GET /nodes/Owner/REST/remote', 'POST /REST/nodeURLs'].sort());
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    expect((await scene(page)).cards.find(card => card.text.includes('Owner'))).toMatchObject({ x: owner.x, y: owner.y });
    const savedAfterReload = await exportPageLayout(page, 'Export layout');
    expect(savedAfterReload.cards.find(card => card.key === OWNER)).toEqual({ key: OWNER, x: owner.x, y: owner.y, pinned: true });
    await selectNative(page, '.topology-card', old.id);
    await page.locator('.canvas-stage').press('p');
    const details = page.getByRole('dialog', { name: 'Connection details Old Peer' });
    await expect(details).toContainText('Not found in this scan');
    await details.getByRole('button', { name: 'Remove from saved map' }).press('Enter');
    const confirmation = page.locator('[data-remembered-confirmation]');
    await expect(confirmation).toContainText('does not delete the Nodel node');
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await confirmation.getByRole('button', { name: 'Remove from saved map' }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Old Peer removed from the saved map.' })).toBeVisible();
    expect((await scene(page)).cards.map(card => card.id)).not.toContain(old.id);
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 shown');
    expect((await scene(page)).cards.map(card => card.id)).not.toContain(old.id);
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
    expect((await exportPageLayout(page)).cards.some(card => card.key === OLD)).toBe(false);
  } finally { unlock(); }
});

test('incomplete discovery keeps history, selected events stay labeled, and clear is local and durable', async ({ page }) => {
  await seedTopology(page);
  await seedLegacyPin(page, OLD, -55, 100);
  const { requests, unlock } = await wireFixture(page, { failInventory: true });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  try {
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    unlock();
    await expect(page.locator('[data-topology-short-summary]')).toContainText('Live discovery unavailable');
    const current = await scene(page);
    expect(current.cards.every(card => card.bins.length === 0 && card.text.includes('Unconfirmed / last seen'))).toBe(true);
    await selectNative(page, '.topology-wire', current.wires.find(wire => wire.kind === 'event')!.id);
    await expect(page.locator('.canvas-failure')).toContainText(/last-known/i);
    await page.getByRole('button', { name: 'Clear device map' }).click();
    const confirmation = page.locator('[data-remembered-confirmation]');
    await expect(confirmation).toContainText('Export the layout first');
    await confirmation.getByRole('button', { name: 'Cancel' }).press('Enter');
    expect((await scene(page)).cards).toHaveLength(3);
    await page.getByRole('button', { name: 'Clear device map' }).click();
    await confirmation.getByRole('button', { name: 'Clear device map' }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Device map cleared.' })).toBeVisible();
    expect((await scene(page)).cards).toHaveLength(0);
    expect([...requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
    expect(await exportPageLayout(page)).toEqual({ format: 'nodel-topology-layout', version: 1, sourcePage: TOPOLOGY, cards: [] });
  } finally { unlock(); }
});

async function holdInitialIndexedDb(page: Page, failOnRelease = false) {
  await page.addInitScript(fail => {
    if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'reload') return;
    const open = IDBFactory.prototype.open;
    document.addEventListener('allow-test-storage', () => { IDBFactory.prototype.open = open; }, { once: true });
    IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number): IDBOpenDBRequest {
      const real = open.call(this, name, version);
      const delayed: Partial<IDBOpenDBRequest> = {};
      Object.defineProperties(delayed, { result: { get: () => real.result }, transaction: { get: () => real.transaction },
        error: { get: () => fail ? new DOMException('Storage denied', 'SecurityError') : real.error } });
      real.onsuccess = event => {
        const finish = () => {
          if (fail) { real.result.close(); delayed.onerror?.call(delayed as IDBOpenDBRequest, new Event('error')); }
          else delayed.onsuccess?.call(delayed as IDBOpenDBRequest, event);
        };
        document.addEventListener('allow-test-storage', finish, { once: true });
      };
      return delayed as IDBOpenDBRequest;
    };
  }, failOnRelease);
  return () => page.evaluate(() => document.dispatchEvent(new Event('allow-test-storage')));
}

test('live-first does not wait for IndexedDB or rewind mounted cards on late history', async ({ page }) => {
  await seedTopology(page);
  const { unlock } = await wireFixture(page, {});
  unlock();
  const releaseStorage = await holdInitialIndexedDb(page);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-topology-scrim]')).toBeHidden();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  const before = await scene(page);
  expect(before.cards).toHaveLength(2);
  await releaseStorage();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  const after = await scene(page);
  expect(after.camera).toEqual(before.camera);
  expect(after.wires).toEqual(before.wires);
  for (const card of before.cards) expect(after.cards.find(row => row.id === card.id)).toEqual(card);
  // Let the real entry's writer settle, then read the disk rather than merely
  // checking that live-first handoff left the current shapes in place.
  const reader = await page.context().newPage();
  await navigate(reader);
  try {
    const read = () => reader.evaluate(async (path) => {
      const { layout, observations } = await window.rememberedFixture.store(path).read();
      return { owner: layout?.cards.get('simple:owner'), peer: layout?.cards.get('simple:newpeer'), camera: layout?.camera,
        assigned: observations?.assignments.some(row => row.endpoint === 'Start') };
    }, TOPOLOGY);
    await expect.poll(read).toEqual({ owner: { x: 30, y: 78, pinned: true }, peer: { x: 760, y: 78, pinned: true },
      camera: { cx: 490, cy: 280, scale: 0.85 }, assigned: true });
  } finally { await reader.close(); }
});

test('live-first accepts drag, pan and zoom while the durable baseline is delayed', async ({ page, context }) => {
  await seedTopology(page);
  const { unlock } = await wireFixture(page, {});
  unlock();
  const releaseStorage = await holdInitialIndexedDb(page);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await expect(page.getByText('Layout edits will be saved after the saved layout is checked.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear device map' })).toBeHidden();
  const before = await scene(page);
  const moved = await dropSavedOwner(page);
  await page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    if (!stage) throw new Error('Missing stage');
    const event = { evt: { button: 0 } };
    stage.fire('dragstart', event, true);
    stage.position({ x: stage.x() + 96, y: stage.y() - 54 });
    stage.fire('dragmove', event, true);
    stage.fire('dragend', event, true);
  });
  const panned = (await scene(page)).camera!;
  expect(panned[0]).not.toBe(before.camera![0]);
  expect(panned[1]).not.toBe(before.camera![1]);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  const edited = await scene(page);
  expect(edited.camera![2]).toBeGreaterThan(panned[2]!);
  expect(edited.cards.find(card => card.text.includes('Owner'))).toMatchObject(moved);
  expect(await page.evaluate(key => sessionStorage.getItem(key), journalKey)).toBeNull();
  await releaseStorage();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  const after = await scene(page);
  expect(after.camera).toEqual(edited.camera);
  for (const card of edited.cards) expect(after.cards.find(row => row.id === card.id)).toEqual(card);

  const reader = await context.newPage();
  await navigate(reader);
  try {
    const read = () => reader.evaluate(async (path) => {
      const { layout } = await window.rememberedFixture.store(path).read();
      return { owner: layout?.cards.get('simple:owner'), newPeer: layout?.cards.get('simple:newpeer'),
        oldPeer: layout?.cards.get('simple:oldpeer'), camera: layout?.camera };
    }, TOPOLOGY);
    await expect.poll(read).toEqual({ owner: { ...moved, pinned: true }, newPeer: { x: 760, y: 78, pinned: true }, oldPeer: { x: 395, y: 78, pinned: true },
      camera: { cx: edited.camera![0], cy: edited.camera![1], scale: edited.camera![2] } });
  } finally { await reader.close(); }
});

test('a tall pending pin is revealed exactly without overlapping an auto-placed neighbor', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1200 });
  await navigate(page);
  expect(await page.evaluate(async (path) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, { cards: new Map([['simple:owner', { key: 'simple:owner', name: 'Owner', lastSeenAt: 1 }]]),
      positions: new Map([['simple:owner', { x: 0, y: 0, pinned: true }], ['simple:reserved', { x: 368, y: -450, pinned: true }],
        ['simple:delayed', { x: 2000, y: 0, pinned: true }]]),
      camera: { cx: 330, cy: 180, scale: 0.85 } })).status;
  }, TOPOLOGY)).toBe('committed');
  let releaseLocal!: () => void, releaseOwner!: () => void, releaseDiscovery!: () => void;
  const localHold = new Promise<void>(resolve => { releaseLocal = resolve; });
  const ownerHold = new Promise<void>(resolve => { releaseOwner = resolve; });
  const discoveryHold = new Promise<void>(resolve => { releaseDiscovery = resolve; });
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') {
      await localHold;
      return route.fulfill({ json: { nodes: { Owner: {}, Delayed: {} } } });
    }
    if (pathname === '/nodes/Owner/REST/remote') {
      await ownerHold;
      return route.fulfill({ json: { actions: { Power: { node: 'Target', action: 'Go' } } } });
    }
    if (pathname === '/nodes/Delayed/REST/remote') {
      await discoveryHold;
      const actions = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`Alias${i}`, { node: 'Reserved', action: `Port${i}` }]));
      return route.fulfill({ json: { actions } });
    }
    return route.fulfill({ json: [] });
  });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
    releaseLocal();
    releaseOwner();
    await expect.poll(async () => (await scene(page)).cards.some(card => card.text.includes('Target'))).toBe(true);
    const target = (await scene(page)).cards.find(card => card.text.includes('Target'))!;
    releaseDiscovery();
    await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Reserved'))).toMatchObject({ x: 368, y: -450 });
    expect((await scene(page)).cards.find(card => card.text.includes('Target'))).toMatchObject({ x: target.x, y: target.y });
    const rectangles = await page.evaluate(() => {
      const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
      const rect = (name: string) => {
        const group = stage?.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === name));
        const card = group?.find('Rect')[0];
        if (!group || !card) throw new Error(`Missing card geometry for ${name}`);
        return { left: group.x(), top: group.y(), right: group.x() + card.width(), bottom: group.y() + card.height() };
      };
      return { pin: rect('Reserved'), neighbor: rect('Target') };
    });
    const { pin, neighbor } = rectangles;
    expect(pin.bottom - pin.top).toBe(526); // all 16 rows, not the minimum-size stand-in
    expect(pin.right <= neighbor.left || neighbor.right <= pin.left || pin.bottom <= neighbor.top || neighbor.bottom <= pin.top).toBe(true);
  } finally { releaseLocal(); releaseOwner(); releaseDiscovery(); }
});

test('a pending pin prevents expanding an already-mounted card into its space', async ({ page }) => {
  await navigate(page);
  expect(await page.evaluate(async (path) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const owner = 'simple:owner', target = 'simple:target';
    const observations = [ { key: owner, name: 'Owner', lastSeenAt: 1 }, { key: target, name: 'Target', lastSeenAt: 1 } ];
    const rows = Array.from({ length: 16 }, (_, i) => ({ ownerKey: owner, targetKey: target, kind: 'action' as const, alias: `Alias${i}`, endpoint: `Port${i}` }));
    return (await store.commit(revision!, { cards: new Map(observations.map(row => [row.key, row])),
      assignments: new Map(rows.map(row => [JSON.stringify(['binding', owner, 'action', `simple:${row.alias.toLowerCase()}`]), row])),
      positions: new Map([[owner, { x: 0, y: 0, pinned: true }], [target, { x: 550, y: 0, pinned: true }],
        ['simple:reserved', { x: 0, y: 420, pinned: true }]]),
      camera: { cx: 350, cy: 220, scale: 0.85 } })).status;
  }, TOPOLOGY)).toBe('committed');
  const network = await wireFixture(page, { failInventory: true });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('16 last-known wires');
  const owner = (await scene(page)).cards.find(card => card.text.includes('Owner'))!;
  await selectNative(page, '.topology-card', owner.id);
  await page.locator('.canvas-stage').press('p');
  const chooser = page.getByRole('dialog', { name: 'Connection details Owner' });
  await chooser.getByRole('button', { name: 'Expand ports' }).click();
  await expect(chooser).toContainText('Not enough room to expand');
});

test('accepted alternate owner route retains current assignments without erasing omitted history', async ({ page, context }) => {
  await seedTopology(page);
  const setup = (tab: Page) => tab.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') return route.fulfill({ json: { nodes: {} } });
    if (pathname === '/REST/nodeURLs') return route.fulfill({ json: [
      { node: 'Owner', address: `${origin}/nodes/Owner/` },
      { node: 'Owner', name: 'Rejected Identity', address: `${origin}/nodes/RejectedIdentity/` },
      { node: 'New Peer', address: `${origin}/nodes/NewPeer/` }
    ] });
    if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: { Power: { node: 'New Peer', action: 'Start' } } } });
    if (pathname === '/nodes/NewPeer/REST/remote') return route.fulfill({ json: {} });
    return route.fulfill({ status: 404, json: {} });
  });
  const baseline = await context.newPage();
  await setup(baseline);
  await setup(page);
  await baseline.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await expect.poll(async () => (await scene(baseline)).wires.filter(wire => !wire.historical).map(wire => wire.kind)).toEqual(['action']);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect.poll(async () => (await scene(page)).wires.filter(wire => !wire.historical).map(wire => wire.kind)).toEqual(['action']);
  expect((await scene(page)).wires.filter(wire => wire.historical).map(wire => wire.kind)).toEqual(['event']);
  expect((await scene(page)).cards.every(card => card.bins.length === 0)).toBe(true);
  await baseline.close();
});

test('two untouched offline restores do not open an IndexedDB write transaction or change the saved revision', async ({ page, context }) => {
  await seedTopology(page);
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await auditRollbackStorage(tab);
    const network = await wireFixture(tab, { failInventory: true });
    network.unlock();
    await tab.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await expect(tab.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  }
  await page.waitForTimeout(450); // beyond the 350ms settle/debounce window
  for (const tab of [page, other]) expect(await tab.evaluate(() => window.rollbackIdbAudit)).not.toContain('tx:readwrite');
  await navigate(other);
  expect(await other.evaluate(async path => (await window.rememberedFixture.store(path).read()).revision, TOPOLOGY)).toBe(1);
});

const journalKey = `nodel.topology-canvas.pending-edits.v1:${TOPOLOGY}`;

async function dropSavedOwner(page: Page) {
  return page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    const card = stage?.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === 'Owner'));
    if (!card) throw new Error('Missing owner');
    const point = { x: card.x() + 92, y: card.y() + 38 };
    const event = { evt: { button: 0 } };
    card.fire('dragstart', event, true);
    card.position(point);
    card.fire('dragmove', event, true);
    card.fire('dragend', event, true);
    return point;
  });
}

async function physicalCardPoint(page: Page, name: string) {
  const { x, y } = (await page.locator('.canvas-stage').boundingBox())!;
  return page.evaluate(({ name, x, y }) => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const card = stage.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === name))!;
    const body = card.find('Rect')[0]!;
    return { x: x + stage.x() + (card.x() + body.width() / 2) * stage.scaleX(),
      y: y + stage.y() + (card.y() + body.height() / 2) * stage.scaleX() };
  }, { name, x, y });
}

async function selectTwoCards(page: Page, a: string, b: string) {
  await page.getByRole('button', { name: 'Select tool' }).click();
  const first = await physicalCardPoint(page, a), second = await physicalCardPoint(page, b);
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('Shift');
  await expect(page.locator('[data-selection-status]')).toHaveText('2 nodes selected');
  return first;
}

test('physical group drop uses one journal, one IDB transaction and one wire settlement at non-unit zoom', async ({ page, context }) => {
  await seedTopology(page);
  await page.evaluate(async ({ path, old }) => {
    const store = window.rememberedFixture.store(path);
    const { revision, layout } = await store.read();
    await store.commit(revision!, { positions: new Map([[old, { ...layout!.cards.get(old)!, pinned: false }]]) });
  }, { path: TOPOLOGY, old: OLD });
  await auditRollbackStorage(page);
  await page.addInitScript(key => {
    const writes: string[] = [];
    Reflect.set(window, 'groupJournalWrites', writes);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, item, value) {
      if (item === key) writes.push(value);
      return setItem.call(this, item, value);
    };
  }, journalKey);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const { x, y } = await selectTwoCards(page, 'Owner', 'Old Peer');
  const before = await scene(page);
  const expectedWires = before.wires.map(({ id }) => id).sort();
  expect(expectedWires).toHaveLength(2);
  const scale = before.camera![2]!;
  expect(scale).not.toBe(1);
  const events = () => page.evaluate(() => performance.getEntriesByName('topology:card-movement').map(mark => (mark as PerformanceMark).detail as {
    phase: string; wireIds: string[]; settlements: number;
  }));
  const writes = () => page.evaluate(() => ({ journal: Reflect.get(window, 'groupJournalWrites') as string[], tx: window.rollbackIdbAudit.filter(row => row === 'tx:readwrite').length }));
  const settled = await writes();

  for (const finish of ['zero', 'escape', 'hidden', 'freeze'] as const) {
    await page.evaluate(() => performance.clearMarks('topology:card-movement'));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 40, { steps: 5 });
    await expect.poll(events).not.toHaveLength(0);
    expect(await writes()).toEqual(settled);
    if (finish === 'escape') await page.keyboard.press('Escape');
    else if (finish === 'zero') await page.mouse.move(x, y);
    else if (finish === 'freeze') {
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      await page.mouse.move(x + 110, y + 70);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    } else await page.evaluate(() => {
      const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
      const member = stage.find('.topology-card').find(card => card.find('Text').some(label => label.text() === 'Old Peer'))!;
      (member as NativeShape & { hide(): void; show(): void }).hide();
      (member as NativeShape & { hide(): void; show(): void }).show();
    });
    await page.mouse.up();
    expect((await scene(page)).cards).toEqual(before.cards);
    expect(await writes()).toEqual(settled);
    expect((await events()).every(({ phase, settlements }) => phase !== 'drop' && settlements === 0)).toBe(true);
  }
  const reader = await context.newPage();
  await navigate(reader);
  const read = () => reader.evaluate(async ({ path, owner, old, next }) => {
    const recorded = await window.rememberedFixture.store(path).read();
    return { revision: recorded.revision, owner: recorded.layout?.cards.get(owner), old: recorded.layout?.cards.get(old), next: recorded.layout?.cards.get(next) };
  }, { path: TOPOLOGY, owner: OWNER, old: OLD, next: NEW });
  const baseline = await read();
  expect([baseline.owner?.pinned, baseline.old?.pinned]).toEqual([true, false]);
  await page.evaluate(() => performance.clearMarks('topology:card-movement'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 54, y - 28, { steps: 5 });
  await expect.poll(events).not.toHaveLength(0);
  expect(await writes()).toEqual(settled);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.click());
  await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Clear device map')?.click());
  await expect(page.locator('[data-remembered-confirmation]')).toBeHidden();
  // The trusted release goes farther than the last pointermove. It must not
  // merely commit the last sampled animation frame.
  const pointer = await context.newCDPSession(page);
  await pointer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 72, y: y - 41, button: 'left', buttons: 0, clickCount: 1 });
  await pointer.detach();
  const moved = await scene(page);
  for (const card of moved.cards) {
    const origin = before.cards.find(row => row.id === card.id)!;
    if (card.text.includes('New Peer')) expect(card).toEqual(origin);
    else {
      expect(card.x - origin.x).toBeCloseTo(72 / scale, 7);
      expect(card.y - origin.y).toBeCloseTo(-41 / scale, 7);
    }
  }
  expect(moved.camera).toEqual(before.camera);
  const journal = (await writes()).journal.slice(settled.journal.length);
  expect(journal).toHaveLength(1);
  const batch = JSON.parse(journal[0]!) as { positions: [string, { pinned: boolean }][] };
  expect([...batch.positions].sort()).toEqual([[OLD, expect.objectContaining({ pinned: true })], [OWNER, expect.objectContaining({ pinned: true })]]);
  const marks = await events();
  expect(marks.filter(({ phase }) => phase === 'drop')).toEqual([{ phase: 'drop', wireIds: expect.arrayContaining(expectedWires), settlements: 1 }]);
  for (const { wireIds, phase, settlements } of marks) {
    expect(wireIds.sort()).toEqual(expectedWires);
    expect(settlements).toBe(phase === 'drop' ? 1 : 0);
  }
  await expect.poll(async () => (await read()).revision).toBe(baseline.revision! + 1);
  const durable = await read();
  expect(durable.next).toEqual(baseline.next);
  for (const [name, position] of [['Owner', durable.owner], ['Old Peer', durable.old]] as const) {
    const card = moved.cards.find(row => row.text.includes(name))!;
    expect(position).toEqual({ x: card.x, y: card.y, pinned: true });
  }
  expect((await writes()).tx - settled.tx).toBe(1);
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  for (const card of (await scene(page)).cards) expect(card).toEqual(moved.cards.find(row => row.id === card.id));
  await reader.close();
});

test('a rollback group drop writes one session snapshot and never opens IndexedDB', async ({ page }) => {
  await auditRollbackStorage(page);
  await page.addInitScript(key => {
    const writes: string[] = [];
    Reflect.set(window, 'groupSessionWrites', writes);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, item, value) {
      if (item === key) writes.push(value);
      return setItem.call(this, item, value);
    };
  }, LEGACY_KEY);
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 complete');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const writes = () => page.evaluate(() => Reflect.get(window, 'groupSessionWrites') as string[]);
  await expect.poll(writes).not.toHaveLength(0);
  const before = (await writes()).length;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 42, y + 24, { steps: 5 });
  expect(await writes()).toHaveLength(before);
  await page.mouse.up();
  await expect.poll(writes).toHaveLength(before + 1);
  const { cards } = JSON.parse((await writes()).at(-1)!) as { cards: [string, number, number, boolean][] };
  expect(cards.sort()).toEqual((await scene(page)).cards.map(card => [card.id, card.x, card.y, true]).sort());
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual([]);
});

test('a failed group save leaves disk unchanged and reports the quota warning', async ({ page, context }) => {
  await seedTopology(page);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const { x, y } = await selectTwoCards(page, 'Owner', 'Old Peer');
  const reader = await context.newPage();
  await navigate(reader);
  const read = () => reader.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, positions: [...layout!.cards] };
  }, TOPOLOGY);
  const before = await read();
  await page.evaluate(async path => {
    const { RememberedMapStore } = await import(path) as typeof Store;
    const commit = RememberedMapStore.prototype.commit;
    RememberedMapStore.prototype.commit = function (revision, delta, options) {
      if (!delta.positions?.size) return commit.call(this, revision, delta, options);
      return Promise.resolve({ status: 'failed', warning: { section: 'storage', code: 'quota' } });
    };
  }, '/src/experiments/konva-canvas/remembered-map-store.ts');
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 60, y + 25, { steps: 4 }); await page.mouse.up();
  await expect(page.getByRole('status').filter({ hasText: /quota/i })).toBeVisible();
  expect(await read()).toEqual(before);
  await expect(page.locator('[data-selection-status]')).toHaveText('2 nodes selected');
  await reader.close();
});

test('a physical group drop beats delayed IDB positions without letting late cards join', async ({ page, context }) => {
  await seedTopology(page);
  (await wireFixture(page, {})).unlock();
  const releaseStorage = await holdInitialIndexedDb(page);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 55, y + 31, { steps: 5 });
  await expect.poll(async () => (await scene(page)).cards.map(card => card.x)).not.toEqual(before.cards.map(card => card.x));
  await releaseStorage();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  const lastKnown = (await scene(page)).cards.find(card => card.text.includes('Old Peer'))!;
  await page.mouse.move(x + 82, y + 43); await page.mouse.up();
  const after = await scene(page);
  expect(after.cards.find(card => card.id === lastKnown.id)).toEqual(lastKnown);
  for (const card of before.cards) {
    const moved = after.cards.find(row => row.id === card.id)!;
    expect(moved.x - card.x).toBeCloseTo(82 / before.camera![2]!, 7);
    expect(moved.y - card.y).toBeCloseTo(43 / before.camera![2]!, 7);
  }
  const reader = await context.newPage();
  await navigate(reader);
  await expect.poll(() => reader.evaluate(async path => {
    const { layout } = await window.rememberedFixture.store(path).read();
    return ['simple:owner', 'simple:newpeer'].map(key => layout?.cards.get(key));
  }, TOPOLOGY)).toEqual(['Owner', 'New Peer'].map(name => {
    const { x, y } = after.cards.find(card => card.text.includes(name))!;
    return { x, y, pinned: true };
  }));
  await reader.close();
});

for (const finish of ['cancel', 'commit'] as const) {
  test(`late mounted pins survive ${finish} without rewinding live coordinates`, async ({ page, context }) => {
    await seedTopology(page);
    (await wireFixture(page, {})).unlock();
    const releaseStorage = await holdInitialIndexedDb(page);
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
    await page.evaluate(async path => {
      const scene = await import(path) as typeof MoveScene;
      scene.observeCardMovement(record => { Reflect.set(window, 'pinMovement', record); });
    }, '/src/experiments/konva-canvas/main.ts');
    const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
    const first = await scene(page);
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + 50, y + 30, { steps: 4 });
    await expect.poll(async () => (await scene(page)).cards[0]!.x).not.toBe(first.cards[0]!.x);
    const preview = await scene(page);
    await releaseStorage();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
    for (const card of preview.cards) expect((await scene(page)).cards.find(row => row.id === card.id)).toMatchObject({ x: card.x, y: card.y });
    if (finish === 'cancel') await page.keyboard.press('Escape');
    await page.mouse.up();
    const reader = await context.newPage();
    await navigate(reader);
    const read = () => reader.evaluate(async path => (await window.rememberedFixture.store(path).read()).layout?.cards.get('simple:owner'), TOPOLOGY);
    const record = await page.evaluate(() => Reflect.get(window, 'pinMovement') as { before: { id: string; x: number; y: number; pinned: boolean }[] } | undefined);
    if (finish === 'commit') {
      expect(record?.before).toHaveLength(first.cards.length);
      expect(record?.before).toEqual(expect.arrayContaining(first.cards.map(({ id, x, y }) => ({ id, x, y, pinned: true }))));
      const dropped = (await scene(page)).cards.find(card => card.text.includes('Owner'))!;
      await expect.poll(read).toEqual({ x: dropped.x, y: dropped.y, pinned: true });
      expect(await page.evaluate(async path => {
        const scene = await import(path) as typeof MoveScene;
        return scene.replayCardMovement(Reflect.get(window, 'pinMovement') as Parameters<typeof scene.replayCardMovement>[0]);
      }, '/src/experiments/konva-canvas/main.ts')).toBe(true);
    } else {
      expect(record).toBeUndefined();
      expect(await read()).toEqual({ x: 30, y: 78, pinned: true });
    }
    const live = await scene(page);
    for (const card of first.cards) expect(live.cards.find(row => row.id === card.id)).toMatchObject({ x: card.x, y: card.y });
    const exported = await exportPageLayout(page, 'Export layout');
    for (const [name, key] of [['Owner', OWNER], ['New Peer', NEW]]) {
      const card = first.cards.find(row => row.text.includes(name!))!;
      expect(exported.cards.find(row => row.key === key)).toEqual({ key, x: card.x, y: card.y, pinned: true });
    }
    await reader.close();
  });
}

const undoMembers = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
const undoPositions = new Map(undoMembers.map((name, i) => [`simple:${name.toLowerCase()}`, {
  x: (i % 3) * 410, y: Math.floor(i / 3) * 250, pinned: i % 2 === 0
}]));

async function seedSixForUndo(page: Page, confirmAbsence = false) {
  await navigate(page);
  await page.evaluate(async ({ path, names, positions }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    await store.commit(revision!, { positions: new Map(positions), camera: { cx: 520, cy: 190, scale: .8 },
      cards: new Map(names.map(name => {
        const key = `simple:${name.toLowerCase()}`;
        return [key, { key, name, lastSeenAt: 1_700_000_000_000 }];
      })) });
  }, { path: TOPOLOGY, names: undoMembers, positions: [...undoPositions] });
  (await wireFixture(page, confirmAbsence ? { empty: true } : { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('6 last-known cards');
}

async function placeUndoGroup(page: Page) {
  const status = page.locator('[data-selection-status]');
  await page.getByRole('button', { name: 'Select tool' }).click();
  const { x, y } = (await page.locator('.canvas-stage').boundingBox())!;
  const { start, end } = await page.evaluate(({ x, y }) => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const cards = stage.find('.topology-card');
    const s = stage.scaleX();
    return {
      start: { x: x + stage.x() + Math.min(...cards.map(card => card.x())) * s - 15, y: y + stage.y() + Math.min(...cards.map(card => card.y())) * s - 15 },
      end: { x: x + stage.x() + Math.max(...cards.map(card => card.x() + card.find('Rect')[0]!.width())) * s + 15,
        y: y + stage.y() + Math.max(...cards.map(card => card.y() + card.find('Rect')[0]!.height())) * s + 15 }
    };
  }, { x, y });
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 7 });
  await expect.poll(() => page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    return stage.find('.selection-outline').length;
  })).toBe(6);
  await page.mouse.up();
  await expect(status).toHaveText('6 nodes selected');
  const excluded = await physicalCardPoint(page, 'Foxtrot');
  await page.keyboard.down('Shift'); await page.mouse.click(excluded.x, excluded.y); await page.keyboard.up('Shift');
  await expect(status).toHaveText('5 nodes selected');
  const before = await scene(page);
  const origin = await physicalCardPoint(page, 'Alpha');
  expect(before.camera?.[2]).not.toBe(1);
  await page.mouse.move(origin.x, origin.y); await page.mouse.down();
  await page.mouse.move(origin.x + 63, origin.y + 39, { steps: 5 }); await page.mouse.up();
  const after = await scene(page);
  for (const card of before.cards) {
    const moved = after.cards.find(({ id }) => id === card.id)!;
    if (card.text.includes('Foxtrot')) expect(moved).toEqual(card);
    else {
      expect(moved.x - card.x).toBeCloseTo(63 / before.camera![2]!, 7);
      expect(moved.y - card.y).toBeCloseTo(39 / before.camera![2]!, 7);
    }
  }
  expect(after.camera).toEqual(before.camera);
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 5 nodes · Undo');
  return { before, after };
}

for (const method of ['button', 'Control+z', 'Meta+z'] as const) {
  test(`0ms six minus one drag restores all mixed pins with ${method} Undo`, async ({ page, context }) => {
    await seedSixForUndo(page);
    const { before, after } = await placeUndoGroup(page);
    const status = page.locator('[data-selection-status]');
    const undo = page.getByRole('button', { name: 'Undo last move' });
    const diagram = page.locator('.canvas-stage');
    if (method !== 'button') {
      const reader = await context.newPage(); await navigate(reader);
      await expect.poll(() => reader.evaluate(async path => {
        const { layout } = await window.rememberedFixture.store(path).read();
        return layout?.cards.get('simple:alpha')?.x;
      }, TOPOLOGY)).toBe(after.cards.find(card => card.text.includes('Alpha'))?.x);
      await reader.close();
      await page.bringToFront();
    }
    if (method === 'Meta+z') {
      await page.getByRole('button', { name: 'Zoom in' }).click();
      const excluded = await physicalCardPoint(page, 'Foxtrot');
      await page.mouse.click(excluded.x, excluded.y);
      await expect(status).toHaveText('1 node selected');
    }
    const camera = (await scene(page)).camera;
    if (method === 'button') await undo.click();
    else { await expect(diagram).toBeFocused(); await page.keyboard.press(method); }
    await expect(diagram).toBeFocused();
    expect((await scene(page)).cards).toEqual(before.cards);
    expect((await scene(page)).camera).toEqual(camera);
    await expect(status).toHaveText(method === 'Meta+z' ? '1 node selected' : '5 nodes selected');
    await expect(undo).toBeDisabled();
    await page.keyboard.press('Control+z');
    expect((await scene(page)).cards).toEqual(before.cards);
    // Exercise journal recovery even if the coalesced batch has not committed.
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('6 last-known cards');
    await expect(undo).toBeDisabled();
    expect((await scene(page)).cards).toEqual(before.cards);
    const exported = await exportPageLayout(page, 'Export layout');
    expect(new Map(exported.cards.map(({ key, x, y, pinned }) => [key, { x, y, pinned }]))).toEqual(undoPositions);
  });
}

for (const storage of ['delayed', 'fail-during-undo', 'failed-before-undo'] as const) test(`Undo restores origins with ${storage} IDB and only saves after a valid read`, async ({ page, context }) => {
  await seedTopology(page);
  (await wireFixture(page, {})).unlock();
  const releaseStorage = await holdInitialIndexedDb(page, storage !== 'delayed');
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 45, y + 25, { steps: 4 }); await page.mouse.up();
  const after = await scene(page);
  expect(after.cards).not.toEqual(before.cards);
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await expect(undo).toBeEnabled();
  const unavailable = page.getByRole('status').filter({ hasText: 'Saved map storage: unavailable' });
  if (storage === 'failed-before-undo') { await releaseStorage(); await expect(unavailable).toBeVisible(); }
  if (storage === 'delayed') await page.keyboard.press('Control+z');
  else await undo.click();
  expect((await scene(page)).cards).toEqual(before.cards);
  expect((await scene(page)).camera).toEqual(before.camera);
  await expect(undo).toBeDisabled();
  if (storage !== 'failed-before-undo') await releaseStorage();
  if (storage === 'delayed') await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  else await expect(unavailable).toBeVisible();
  for (const card of before.cards) expect((await scene(page)).cards.find(({ id }) => id === card.id)).toMatchObject({ x: card.x, y: card.y });
  const exported = await exportPageLayout(page, 'Export layout');
  expect(exported.cards.filter(({ key }) => key === OWNER || key === NEW).map(({ key, pinned }) => [key, pinned])).toEqual([[NEW, storage === 'delayed'], [OWNER, storage === 'delayed']]);
  const reader = await context.newPage(); await navigate(reader);
  // Wait for a post-read camera batch to flush before inspecting the durable rows.
  if (storage === 'delayed') {
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => reader.evaluate(async path => (await window.rememberedFixture.store(path).read()).layout?.camera?.scale, TOPOLOGY))
      .toBe((await scene(page)).camera![2]);
  }
  expect(await reader.evaluate(async path => {
    const { layout } = await window.rememberedFixture.store(path).read();
    return [layout?.cards.get('simple:owner'), layout?.cards.get('simple:newpeer')];
  }, TOPOLOGY)).toEqual(storage === 'delayed' ? ['Owner', 'New Peer'].map(name => {
    const { x, y } = before.cards.find(card => card.text.includes(name))!;
    return { x, y, pinned: true };
  }) : [{ x: 30, y: 78, pinned: true }, { x: 760, y: 78, pinned: true }]);
  await reader.close();
});

for (const [peerPin, newer] of [[true, false], [false, false], [false, true]] as const) test(`delayed group Undo reloads known and unresolved pins (Peer pin: ${peerPin}, newer move: ${newer})`, async ({ page }) => {
  await seedTopology(page);
  await page.evaluate(async ({ path, key, pinned }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const result = await store.commit(revision!, { positions: new Map([[key, { x: 2000, y: 500, pinned }],
      ['simple:oldpeer', { x: 3000, y: 500, pinned: true }]]) });
    if (result.status !== 'committed') throw Error('Seed failed');
  }, { path: TOPOLOGY, key: NEW, pinned: peerPin });
  (await wireFixture(page, {})).unlock();
  const releaseStorage = await holdInitialIndexedDb(page);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  const drag = async (name: string, dx: number, dy: number) => {
    const { x, y } = await physicalCardPoint(page, name);
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up();
  };
  const initial = await scene(page);
  const owner = initial.cards.find(card => card.text.includes('Owner'))!;
  await drag('Owner', 25, 15);
  const before = await scene(page);
  expect(before.cards.find(card => card.id === owner.id)).toMatchObject({ x: owner.x + 25, y: owner.y + 15 });
  expect(initial.cards.find(card => card.text.includes('New Peer'))).not.toMatchObject({ x: 2000, y: 500 });
  await selectTwoCards(page, 'Owner', 'New Peer');
  await drag('Owner', 45, 25);
  await page.keyboard.press('Control+z');
  expect((await scene(page)).cards).toEqual(before.cards);
  if (newer) {
    await page.getByRole('button', { name: 'Pan tool' }).click();
    await drag('New Peer', -35, 40);
  }
  const expected = (await scene(page)).cards;
  if (newer) expect(expected).not.toEqual(before.cards);
  await releaseStorage();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  // Read the restored layout on reload rather than racing a fresh live-first placement.
  const reloadInventory = await wireFixture(page, {});
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  reloadInventory.unlock();
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  const exported = await exportPageLayout(page, 'Export layout');
  for (const [name, key] of [['Owner', OWNER], ['New Peer', NEW]] as const) {
    const { id, x, y } = expected.find(card => card.text.includes(name))!;
    expect((await scene(page)).cards.find(card => card.id === id)).toMatchObject({ x, y });
    expect(exported.cards.find(card => card.key === key)).toEqual({ key, x, y, pinned: key === OWNER || newer || peerPin });
  }
});

test('rollback Undo retains the restored scene and exposes a session quota warning with export', async ({ page }) => {
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 complete');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 40, y + 25, { steps: 4 }); await page.mouse.up();
  const dropped = (await scene(page)).cards.find(card => card.text.includes('Owner'))!;
  await expect.poll(() => page.evaluate(({ key, id }) => {
    const layout = JSON.parse(sessionStorage.getItem(key) ?? '{}') as { cards?: [string, number, number, boolean][] };
    return layout.cards?.find(([cardId]) => cardId === id)?.[1];
  }, { key: LEGACY_KEY, id: dropped.id })).toBe(dropped.x);
  const saved = await page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY);
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, name, value) {
      if (name === key) throw new DOMException('Test quota', 'QuotaExceededError');
      setItem.call(this, name, value);
    };
  }, LEGACY_KEY);
  await page.getByRole('button', { name: 'Undo last move' }).click();
  await expect(page.locator('[data-session-save-warning]')).toBeVisible();
  await expect(page.locator('[data-session-save-warning]')).toContainText('Export the current layout');
  expect((await scene(page)).cards).toEqual(before.cards);
  expect(await page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY)).toBe(saved);
  const exported = await exportPageLayout(page, currentView);
  expect(exported.cards).toHaveLength(2);
  expect(exported.cards.every(card => !card.pinned)).toBe(true);
});

test('rollback cap refuses partial Undo and the next drop until all outstanding move members fit', async ({ page }) => {
  await page.addInitScript(key => {
    if (sessionStorage.getItem(key)) return;
    const cards = Array.from({ length: 2_048 }, (_, index) => [`n-ffff${index.toString(16).padStart(4, '0')}`, index * 20, 10_000, true]);
    sessionStorage.setItem(key, JSON.stringify({ version: 1, cards }));
  }, LEGACY_KEY);
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 complete');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  const drag = async () => {
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + 43, y + 25, { steps: 4 }); await page.mouse.up();
  };
  await drag();
  const moved = await scene(page);
  const read = () => page.evaluate(key => sessionStorage.getItem(key)!, LEGACY_KEY);
  const rows = async () => (JSON.parse(await read()) as { cards: [string, number, number, boolean][] }).cards;
  const movedRows = moved.cards.map(({ id, x, y }) => [id, x, y, true]);
  await expect.poll(rows).toEqual(expect.arrayContaining(movedRows));
  expect(await rows()).toHaveLength(2_048);
  const previous = await read();
  await page.getByRole('button', { name: 'Undo last move' }).click();
  const warning = page.locator('[data-session-save-warning]');
  await expect(warning).toContainText('Export the current layout');
  expect((await scene(page)).cards).toEqual(before.cards);
  expect(await read()).toBe(previous);

  // A new single-card drop fits on its own, but it must not lose the other
  // member of the failed Undo. Explicit lifecycle flush avoids a timing guess.
  await page.getByRole('button', { name: 'Pan tool' }).click();
  await drag();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(warning).toBeVisible();
  expect(await read()).toBe(previous);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));

  // Repinning both previously outstanding members makes the batch fit again.
  await page.getByRole('button', { name: 'Select tool' }).click();
  const point = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 29, point.y + 12, { steps: 4 }); await page.mouse.up();
  const recovered = (await scene(page)).cards.map(({ id, x, y }) => [id, x, y, true]);
  await expect(warning).toBeHidden();
  expect(await rows()).toEqual(expect.arrayContaining(recovered));

  const checkpoint = await read();
  // Hold just the writer timers to guarantee that Undo and the next drop
  // both enter the same debounce window, with no intervening failed save.
  await page.evaluate(() => {
    const original = window.setTimeout;
    const hold = (...args: Parameters<typeof window.setTimeout>) => {
      if (args[1] === 350 || args[1] === 1000) args[1] = 60_000;
      return original(...args);
    };
    Reflect.set(window, 'setTimeout', hold);
  });
  await page.getByRole('button', { name: 'Undo last move' }).click();
  await expect(warning).toBeHidden();
  await page.getByRole('button', { name: 'Pan tool' }).click();
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 20, point.y + 31, { steps: 4 }); await page.mouse.up();
  expect(await read()).toBe(checkpoint);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(warning).toBeVisible();
  expect(await read()).toBe(checkpoint);
});

test('Undo replays the scene even when its batch fails to save and leaves the existing warning', async ({ page, context }) => {
  await seedSixForUndo(page);
  const { before, after } = await placeUndoGroup(page);
  const reader = await context.newPage(); await navigate(reader);
  const read = () => reader.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, alpha: layout?.cards.get('simple:alpha') };
  }, TOPOLOGY);
  await expect.poll(async () => (await read()).alpha?.x).toBe(after.cards.find(card => card.text.includes('Alpha'))!.x);
  const disk = await read();
  await page.evaluate(async path => {
    const { RememberedMapStore } = await import(path) as typeof Store;
    RememberedMapStore.prototype.commit = async () => ({ status: 'failed', warning: { section: 'storage', code: 'quota' } });
  }, '/src/experiments/konva-canvas/remembered-map-store.ts');
  await page.bringToFront();
  await page.getByRole('button', { name: 'Undo last move' }).click();
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  await expect(page.locator('.canvas-saved-map-controls [role="status"]')).toContainText('quota');
  expect((await scene(page)).cards).toEqual(before.cards);
  expect(await read()).toEqual(disk);
  await reader.close();
});

test('Undo ignores editable and modal focus, IME and repeat; canceling a dialog or drag keeps the latest move', async ({ page }) => {
  await seedSixForUndo(page);
  await placeUndoGroup(page);
  const undo = page.getByRole('button', { name: 'Undo last move' });
  const diagram = page.locator('.canvas-stage');
  const oldDrop = (await scene(page)).cards;
  const shortcut = (extra: Pick<KeyboardEventInit, 'repeat' | 'isComposing' | 'keyCode' | 'shiftKey'>) => diagram.evaluate((element, extra) => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'z', ctrlKey: true, bubbles: true, cancelable: true, ...extra
  })), extra);
  for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) expect(await shortcut(extra)).toBe(true);
  await page.evaluate(() => {
    const input = document.createElement('input'); input.setAttribute('aria-label', 'Undo isolation input'); document.querySelector('header')!.append(input);
  });
  const input = page.getByRole('textbox', { name: 'Undo isolation input' });
  await input.focus(); await page.keyboard.type('text'); await page.keyboard.press('Control+z');
  await expect(input).toHaveValue('');
  await page.getByRole('button', { name: 'Clear device map' }).click();
  const dialog = page.locator('[data-remembered-confirmation]');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Meta+z');
  expect(await shortcut({})).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Clear device map' }).focus();
  await expect(undo).toBeEnabled();
  expect((await scene(page)).cards).toEqual(oldDrop);
  await input.evaluate(node => node.remove());

  await page.getByRole('button', { name: 'Pan tool' }).click();
  const origin = await physicalCardPoint(page, 'Alpha');
  await page.mouse.move(origin.x, origin.y); await page.mouse.down();
  await page.mouse.move(origin.x + 22, origin.y + 32, { steps: 3 });
  await expect.poll(async () => (await scene(page)).cards).not.toEqual(oldDrop);
  expect(await shortcut({})).toBe(true);
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape'); // Held-key repeat after cancellation.
  await page.keyboard.up('Escape'); await page.mouse.up();
  expect((await scene(page)).cards).toEqual(oldDrop);
  await expect(undo).toBeEnabled();
  await expect(page.locator('[data-selection-status]')).toHaveText('5 nodes selected');

  await page.mouse.move(origin.x, origin.y); await page.mouse.down();
  await page.mouse.move(origin.x + 22, origin.y + 32, { steps: 3 }); await page.mouse.up();
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 1 node · Undo');
  await undo.focus(); await page.keyboard.press('Enter');
  await expect(diagram).toBeFocused();
  expect((await scene(page)).cards).toEqual(oldDrop);
  expect(await shortcut({})).toBe(true);
  await expect(undo).toBeDisabled();
});

test('Undo rejects a mismatched member atomically and is invalidated by a real external layout conflict', async ({ page, context }) => {
  await seedSixForUndo(page);
  await placeUndoGroup(page);
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const bravo = stage.find('.topology-card').find(card => card.find('Text').some(text => text.text() === 'Bravo'))!;
    (bravo as NativeShape & { x(value: number): void }).x(bravo.x() + 10);
  });
  const mismatched = (await scene(page)).cards;
  await page.keyboard.press('Control+z');
  await expect(undo).toBeDisabled();
  expect((await scene(page)).cards).toEqual(mismatched);

  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('6 last-known cards');
  await page.getByRole('button', { name: 'Pan tool' }).click();
  const origin = await physicalCardPoint(page, 'Alpha');
  await page.mouse.move(origin.x, origin.y); await page.mouse.down();
  await page.mouse.move(origin.x + 20, origin.y + 20, { steps: 4 }); await page.mouse.up();
  const settled = (await scene(page)).cards;
  const alpha = settled.find(card => card.text.includes('Alpha'))!;
  const writer = await context.newPage(); await navigate(writer);
  await expect.poll(() => writer.evaluate(async path => (await window.rememberedFixture.store(path).read()).layout?.cards.get('simple:alpha')?.x, TOPOLOGY)).toBe(alpha.x);
  expect(await writer.evaluate(async path => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, { positions: new Map([['simple:foxtrot', { x: 821, y: 252, pinned: true }]]) })).status;
  }, TOPOLOGY)).toBe('committed');
  await writer.close(); await page.bringToFront();
  await page.getByRole('button', { name: 'Zoom in' }).click(); // Next save detects the actual revision conflict.
  await expect(page.locator('.canvas-saved-map-controls [role="status"]')).toContainText('changed in another page');
  await expect(undo).toBeDisabled();
  await page.locator('.canvas-stage').focus(); await page.keyboard.press('Meta+z');
  expect((await scene(page)).cards).toEqual(settled);
});

for (const mutation of ['arrange', 'import', 'clear', 'forget'] as const) {
  test(`a successful ${mutation} invalidates the previous move`, async ({ page }) => {
    await seedSixForUndo(page, mutation === 'forget');
    await placeUndoGroup(page);
    const undo = page.getByRole('button', { name: 'Undo last move' });
    if (mutation === 'arrange') {
      await page.getByRole('button', { name: 'Arrange by connections' }).click();
      const modal = page.locator('[data-topology-arrange-dialog]');
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: 'Confirm' }).click();
    } else if (mutation === 'import') {
      const exported = await exportPageLayout(page, 'Export layout');
      const full = await page.evaluate(async ({ path, card }) => {
        const modulePath = '/src/experiments/konva-canvas/portable-layout-codec.ts';
        const codec = await import(modulePath) as typeof PortableCodec;
        return codec.encodePortableLayout({ cards: new Map([[card.key, { x: card.x + 5, y: card.y, pinned: true }]]) }, path);
      }, { path: TOPOLOGY, card: exported.cards.find(card => card.key === 'simple:alpha')! });
      await page.getByLabel('Import layout file').setInputFiles({ name: 'undo.json', mimeType: 'application/json', buffer: Buffer.from(full) });
      await page.getByRole('button', { name: 'Apply merge' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Layout merge applied' })).toBeVisible();
    } else if (mutation === 'clear') {
      await page.getByRole('button', { name: 'Clear device map' }).click();
      await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
    } else {
      // Forgetting an unrelated card does not consume the recorded group.
      for (const name of ['Foxtrot', 'Alpha']) {
        await expect.poll(async () => (await scene(page)).cards.find(row => row.text.includes(name))?.bins).toEqual([`Remove ${name} from saved map`]);
        const body = await physicalCardPoint(page, name);
        await page.mouse.click(body.x, body.y);
        await page.keyboard.press('p');
        await page.locator('.canvas-binding-chooser').getByRole('button', { name: 'Remove from saved map' }).click();
        await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Remove from saved map' }).click();
        await expect.poll(async () => (await scene(page)).cards.some(card => card.text.includes(name))).toBe(false);
        if (name === 'Foxtrot') await expect(undo).toBeEnabled();
      }
    }
    await expect(undo).toBeDisabled();
  });
}

for (const finish of ['cancel', 'commit', 'retarget', 'retarget-away', 'remove'] as const) {
  test(`live enrichment preserves movement-origin lanes through ${finish}`, async ({ page }) => {
    await navigate(page);
    await page.evaluate(async path => {
      const key = (name: string) => `simple:${name.toLowerCase()}`;
      const store = window.rememberedFixture.store(path);
      const { revision } = await store.read();
      const rows = [['Alpha', 400, 100], ['Beta', 420, 500], ['Gamma', 440, 270], ['Delta', 850, 500]] as const;
      await store.commit(revision!, {
        cards: new Map(rows.map(([name]) => [key(name), { key: key(name), name, lastSeenAt: 1_700_000_000_000 }])),
        positions: new Map(rows.map(([name, x, y]) => [key(name), { x, y, pinned: true }])),
        assignments: new Map([[JSON.stringify(['binding', key('Alpha'), 'event', 'simple:route']),
          { ownerKey: key('Alpha'), targetKey: key('Beta'), kind: 'event', alias: 'Route', endpoint: 'Input' }]]),
        camera: { cx: 600, cy: 345, scale: 0.85 },
      });
    }, TOPOLOGY);
    // Instrument allocator state in the actual entry, before settlement runs.
    await page.addInitScript(() => {
      const records: unknown[] = [];
      Reflect.set(window, 'dragLaneLedger', records);
      const hook = async () => {
        const path = '/src/experiments/konva-canvas/lane-reservations.ts';
        const { LocalLaneReservations, laneSegmentsConflict } = await import(path) as typeof Lanes;
        const settle = LocalLaneReservations.prototype.settle;
        LocalLaneReservations.prototype.settle = function (batch, nodes) {
          const index = Reflect.get(this, 'reverse') as Map<string, Lanes.LaneRouteDescriptor>;
          const ids = batch.map(edge => edge.id);
          const before = [...index.values()];
          const result = settle.call(this, batch, nodes);
          const after = [...index.values()];
          const pairs = after.flatMap((a, i) => after.slice(i + 1).flatMap(b => a.eligibleSegments.some(x =>
            b.eligibleSegments.some(y => x.cardId === y.cardId && x.side === y.side && laneSegmentsConflict(x, y))) ? [[a.edgeId, b.edgeId]] : []));
          records.push({ ids, before, after, pairs });
          return result;
        };
        document.documentElement.dataset.laneProbe = 'ready';
      };
      window.addEventListener('DOMContentLoaded', () => { void hook(); }, { once: true });
    });
    let openAlpha!: () => void, openGamma!: () => void;
    const alpha = new Promise<void>(resolve => { openAlpha = resolve; });
    const gamma = new Promise<void>(resolve => { openGamma = resolve; });
    await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/REST') await route.fulfill({ json: { nodes: { Alpha: {}, Beta: {}, Gamma: {}, Delta: {} } } });
      else if (pathname === '/REST/nodeURLs') await route.fulfill({ json: [] });
      else if (pathname === '/nodes/Alpha/REST/remote') {
        await alpha;
        await route.fulfill({ json: finish === 'remove' ? {} : { events: { Route: { node: finish.startsWith('retarget') ? 'Delta' : 'Beta', event: 'Input' } } } });
      } else if (pathname === '/nodes/Gamma/REST/remote') {
        await gamma;
        await route.fulfill({ json: { events: { Late: { node: 'Beta', event: 'Input' } } } });
      } else await route.fulfill({ json: {} });
    });
    try {
      await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
      await expect(page.locator('html')).toHaveAttribute('data-lane-probe', 'ready');
      await expect.poll(async () => (await scene(page)).wires.length).toBe(1);
      const original = (await scene(page)).wires[0]!;
      const { x, y } = await physicalCardPoint(page, finish === 'retarget-away' ? 'Beta' : 'Alpha');
      await page.getByRole('button', { name: 'Select tool' }).click();
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x - 90, y - 23, { steps: 4 });
      if (finish === 'retarget-away') {
        const frameIds = () => page.evaluate(() => performance.getEntriesByName('topology:card-movement').flatMap(entry => {
          const { phase, wireIds } = (entry as PerformanceMark).detail as { phase: string; wireIds: string[] };
          return phase === 'frame' ? [wireIds] : [];
        }));
        await expect.poll(frameIds).toContainEqual([original.id]);
        openAlpha();
        await expect.poll(async () => (await scene(page)).wires).toEqual([expect.objectContaining({ id: original.id, historical: false })]);
        await page.evaluate(() => performance.clearMarks('topology:card-movement'));
        await page.mouse.move(x - 110, y - 32, { steps: 3 });
        await expect.poll(frameIds).toContainEqual([]);
        expect((await frameIds()).flat()).not.toContain(original.id);
        await page.mouse.up();
        expect(await page.evaluate(() => performance.getEntriesByName('topology:card-movement').map(entry => (entry as PerformanceMark).detail as unknown)))
          .toContainEqual({ phase: 'drop', wireIds: [], settlements: 0 });
        return;
      }
      const ledger = () => page.evaluate(() => Reflect.get(window, 'dragLaneLedger') as {
        ids: string[]; before: Lanes.LaneRouteDescriptor[]; after: Lanes.LaneRouteDescriptor[]; pairs: string[][];
      }[]);
      if (finish === 'retarget' || finish === 'remove') {
        openAlpha();
        if (finish === 'retarget') await expect.poll(async () => (await scene(page)).wires[0]?.historical).toBe(false);
        else await expect.poll(async () => (await scene(page)).wires.length).toBe(0);
      }
      openGamma();
      await expect.poll(async () => (await scene(page)).wires.length).toBe(finish === 'remove' ? 1 : 2);
      const stationary = (await scene(page)).wires.find(wire => wire.id !== original.id)!;
      const enrichment = (await ledger()).filter(batch => batch.ids.includes(stationary.id)).at(-1)!;
      expect(enrichment).toBeDefined();
      const held = enrichment.before.find(row => row.edgeId === original.id);
      if (finish === 'retarget' || finish === 'remove') expect(held).toBeUndefined();
      else {
        expect(held?.eligibleSegments.length).toBeGreaterThan(0);
        expect(enrichment.after.find(row => row.edgeId === original.id)).toEqual(held);
        expect(enrichment.pairs).toEqual([]);
        expect(enrichment.after.find(row => row.edgeId === stationary.id)?.eligibleSegments.length).toBeGreaterThan(0);
      }
      const count = (await ledger()).length;
      if (finish !== 'commit') await page.keyboard.press('Escape');
      await page.mouse.up();
      const settlement = (await ledger()).slice(count);
      if (finish === 'cancel') expect(settlement.flatMap(batch => batch.pairs)).toEqual([]);
      else if (finish === 'remove') {
        expect(settlement).toHaveLength(0);
        expect((await scene(page)).wires.map(wire => wire.id)).toEqual([stationary.id]);
      }
      else {
        expect(settlement).toHaveLength(1);
        expect(settlement[0]!.ids).toContain(original.id);
        expect(settlement[0]!.after.find(row => row.edgeId === stationary.id)).toEqual(enrichment.after.find(row => row.edgeId === stationary.id));
        if (finish === 'retarget') {
          const beta = enrichment.after.find(row => row.edgeId === stationary.id)!.eligibleSegments.find(segment => segment.axis === 'entryX')!.cardId;
          expect(settlement[0]!.after.find(row => row.edgeId === original.id)?.eligibleSegments.some(segment => segment.cardId === beta)).not.toBe(true);
        }
      }
    } finally { openAlpha(); openGamma(); }
  });
}

test('settled drop survives immediate real-entry reload before the debounced transaction', async ({ page }) => {
  await seedTopology(page);
  const network = await wireFixture(page, { failInventory: true });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const moved = await dropSavedOwner(page);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), journalKey)).toContain('simple:owner');
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  expect((await scene(page)).cards.find(card => card.text.includes('Owner'))).toMatchObject(moved);
  await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), journalKey)).toBeNull();
  await navigate(page);
  expect(await page.evaluate(async path => (await window.rememberedFixture.store(path).read()).layout?.cards.get('simple:owner'), TOPOLOGY))
    .toEqual({ ...moved, pinned: true });
});

for (const barrier of ['clear', 'import', 'forget'] as const) test(`interrupted drop cannot replay across a different tab's ${barrier}`, async ({ page, context }) => {
  await seedTopology(page);
  const other = await context.newPage();
  await navigate(other);
  const network = await wireFixture(page, { failInventory: true });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  await dropSavedOwner(page);
  const interrupted = await page.evaluate(key => sessionStorage.getItem(key), journalKey);
  expect(interrupted).toContain('simple:owner');
  // Keep the old writer from treating the competing operation as an ordinary
  // rebase; the journal deliberately retains its original revision.
  await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); });
  expect(await other.evaluate(async ({ path, barrier }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    if (barrier === 'clear') return (await store.clear(revision!)).status;
    if (barrier === 'forget') return (await store.forget(revision!, { key: 'simple:owner', check: () => true })).status;
    return (await store.mergeLayout(revision!, { cards: new Map([['simple:owner', { x: 302, y: 17, pinned: true }]]) })).status;
  }, { path: TOPOLOGY, barrier })).toBe('committed');
  await page.reload();
  await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), journalKey)).toBeNull();
  const point = await other.evaluate(async (path) => (await window.rememberedFixture.store(path).read()).layout?.cards.get('simple:owner'), TOPOLOGY);
  expect(point).toEqual(barrier === 'import' ? { x: 302, y: 17, pinned: true } : undefined);
});

test('an unrelated failed owner prevents absence, but a complete empty scan allows removal', async ({ page }) => {
  await seedTopology(page);
  const failed = await wireFixture(page, { failedOwner: true });
  failed.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.text).toContain('Unconfirmed / last seen');
  expect((await scene(page)).cards.every(card => !card.bins.length)).toBe(true);
  await page.unrouteAll();
  const empty = await wireFixture(page, { empty: true });
  empty.unlock();
  await page.reload();
  await expect(page.locator('[data-topology-short-summary]')).toContainText('No current nodes found in this scan');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins).toEqual(['Remove Old Peer from saved map']);
  expect([...empty.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
});

test('unavailable storage keeps the live topology and rollback leaves durable history untouched', async ({ page, context }) => {
  await seedTopology(page);
  const noStorage = await context.newPage();
  const broken = await wireFixture(noStorage, {});
  broken.unlock();
  await noStorage.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Storage denied', 'SecurityError'); };
  });
  await noStorage.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(noStorage.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await expect(noStorage.getByRole('status').filter({ hasText: 'storage: unavailable' })).toBeVisible();
  expect((await scene(noStorage)).cards).toHaveLength(2);
  await noStorage.close();
  const rollback = await wireFixture(page, {});
  rollback.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 complete');
  await expect(page.getByRole('button', { name: 'Clear device map' })).toHaveCount(0);
  await navigate(page);
  expect(await page.evaluate(async (path) => (await window.rememberedFixture.store(path).read()).revision, TOPOLOGY)).toBe(1);
});

async function auditRollbackStorage(page: Page, simulateMissingEnumeration = false) {
  await page.addInitScript(({ simulateMissingEnumeration }) => {
    const audit: string[] = window.rollbackIdbAudit = [];
    window.listActualRollbackDatabases = indexedDB.databases.bind(indexedDB);
    if (simulateMissingEnumeration) Object.defineProperty(IDBFactory.prototype, 'databases', { value: undefined });
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (this: IDBFactory, name, version) {
      audit.push(`open:${version ?? 'existing'}`);
      const request = version === undefined ? open.call(this, name) : open.call(this, name, version);
      request.addEventListener('upgradeneeded', () => { audit.push('upgradeneeded'); });
      return request;
    };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, names, mode, options) {
      audit.push(`tx:${mode ?? 'readonly'}`);
      return transaction.call(this, names, mode, options);
    };
    const getAllKeys = IDBObjectStore.prototype.getAllKeys;
    const proto = IDBObjectStore.prototype as IDBObjectStore & { getAllRecords?: (options: { query: IDBKeyRange; count: number }) => IDBRequest };
    const records = proto.getAllRecords;
    if (records) proto.getAllRecords = function (this: IDBObjectStore, options) {
      const lower: unknown = options.query.lower;
      audit.push(`section:${Array.isArray(lower) ? String(lower[1]) : 'unknown'}`);
      return records.call(this, options);
    };
    IDBObjectStore.prototype.getAllKeys = function (this: IDBObjectStore, range, count) {
      const lower: unknown = range instanceof IDBKeyRange ? range.lower : undefined;
      audit.push(`section:${Array.isArray(lower) ? String(lower[1]) : 'unknown'}`);
      return getAllKeys.call(this, range, count);
    };
  }, { simulateMissingEnumeration });
}

interface DownloadedLayout { cards: { key: string; x: number; y: number; pinned: boolean }[]; camera?: { cx: number; cy: number; scale: number } }

const savedDevice = 'Export saved device layout';
const currentView = 'Export current view only';
async function exportPageLayout(page: Page, name = savedDevice): Promise<DownloadedLayout> {
  const button = page.getByRole('button', { name, exact: true });
  if (!(await button.isVisible())) await page.getByText('Layout backup', { exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await button.click();
  const result = await downloaded;
  expect(result.suggestedFilename()).toBe('topology-layout.json');
  return JSON.parse(await readFile(await result.path(), 'utf8')) as DownloadedLayout;
}

test('rollback exports durable positions offline on demand without reading observations, mutating or discovering', async ({ page }) => {
  await seedTopology(page);
  await auditRollbackStorage(page);
  const failed = await wireFixture(page, { failInventory: true });
  failed.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await expect(page.locator('[data-topology-status]')).toHaveText('Discovery unavailable');
  await expect.poll(() => [...failed.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual([]);
  expect((await scene(page)).cards).toHaveLength(0);
  expect(await exportPageLayout(page)).toEqual({ format: 'nodel-topology-layout', version: 1, sourcePage: TOPOLOGY,
    cards: [{ key: NEW, x: 760, y: 78, pinned: true }, { key: OLD, x: 395, y: 78, pinned: true }, { key: OWNER, x: 30, y: 78, pinned: true }],
    camera: { cx: 490, cy: 280, scale: 0.85 } });
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual(['open:existing', 'tx:readonly', 'section:layout']);
  expect((await scene(page)).cards).toHaveLength(0);
  expect([...failed.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
  await navigate(page);
  const readBack = await page.evaluate(async (path) => {
    const { revision, observations } = await window.rememberedFixture.store(path).read();
    return { revision, cards: observations?.cards.length, assignments: observations?.assignments.length };
  }, TOPOLOGY);
  expect(readBack).toEqual({ revision: 1, cards: 3, assignments: 2 });
});

test('rollback exports the dragged and zoomed tab separately from the saved device layout before and after reload', async ({ page }) => {
  await seedTopology(page);
  await auditRollbackStorage(page);
  const network = await wireFixture(page, {});
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  const before = await exportPageLayout(page);
  expect(before.cards).toEqual([{ key: NEW, x: 760, y: 78, pinned: true }, { key: OLD, x: 395, y: 78, pinned: true }, { key: OWNER, x: 30, y: 78, pinned: true }]);
  expect(before.camera).toEqual({ cx: 490, cy: 280, scale: 0.85 });
  const movedFrom = await page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    const card = stage?.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === 'Owner'));
    if (!stage || !card) throw new Error('Missing owner card');
    const point = { x: card.x(), y: card.y() };
    const event = { evt: { button: 0 } };
    // Drive the actual Konva gesture handlers without relying on hit testing
    // through the startup header at a particular Playwright viewport size.
    card.fire('dragstart', event, true);
    card.position({ x: point.x + 96, y: point.y + 38 });
    card.fire('dragmove', event, true);
    card.fire('dragend', event, true);
    return point;
  });
  expect((await scene(page)).cards.find(card => card.text.includes('Owner'))!.x).toBe(movedFrom.x + 96);
  await page.locator('[data-view="zoom-in"]').click();
  const rendered = await scene(page);
  const owner = rendered.cards.find(card => card.text.includes('Owner'))!;
  const actual = await exportPageLayout(page, currentView);
  expect(actual.cards.find(card => card.key === OWNER)).toEqual({ key: OWNER, x: owner.x, y: owner.y, pinned: true });
  expect(actual.cards.map(card => card.key)).not.toContain(OLD);
  expect(actual.cards.at(-1)).not.toEqual(before.cards.at(-1));
  expect(actual.camera).not.toEqual(before.camera);
  expect(actual.camera!.cx).toBeCloseTo(rendered.camera![0]!);
  expect(actual.camera!.cy).toBeCloseTo(rendered.camera![1]!);
  expect(actual.camera!.scale).toBeCloseTo(rendered.camera![2]!);
  expect(await exportPageLayout(page)).toEqual(before);
  // Exercise restore from the settled tab snapshot, not unload-write timing.
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY)).toContain(`,${owner.x},${owner.y},true]`);
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  expect((await scene(page)).cards.find(card => card.text.includes('Owner'))).toMatchObject({ x: owner.x, y: owner.y });
  expect(await exportPageLayout(page, currentView)).toEqual(actual);
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual([]);
  expect(await exportPageLayout(page)).toEqual(before);
  await navigate(page);
  expect(await page.evaluate(async (path) => (await window.rememberedFixture.store(path).read()).revision, TOPOLOGY)).toBe(1);
});

test('live-only export and session storage retain an absent pending pin after an authoritative scan with no durable database', async ({ page }) => {
  await navigate(page);
  await seedLegacyPin(page, 'simple:absent', -500, 80);
  const network = await wireFixture(page, {});
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('inventory coverage complete');
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await page.locator('[data-view="zoom-in"]').click();
  await expect.poll(async () => page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY)).toContain(',-500,80,true]');
  expect((await scene(page)).cards).toHaveLength(2);
  expect(await exportPageLayout(page, currentView)).toMatchObject({ cards: expect.arrayContaining([{ key: 'simple:absent', x: -500, y: 80, pinned: true }]) });
  expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
});

for (const withoutEnumeration of [false, true]) {
  test(`rollback export cannot create or migrate a missing database (enumeration ${withoutEnumeration ? 'absent' : 'available'})`, async ({ page }) => {
    const legacyKey = `nodel.topology-canvas.layout.v1:${TOPOLOGY}`;
    const legacy = await page.evaluate(() => {
      const id = 'n-' + [...JSON.stringify(['node', 'simple:legacy'])].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
      return JSON.stringify({ version: 1, cards: [[id, 125, -48, true]], camera: { cx: 7, cy: 5, scale: 0.9 } });
    });
    const failed = await wireFixture(page, { failInventory: true });
    failed.unlock();
    await page.addInitScript(({ key, legacy }) => { sessionStorage.setItem(key, legacy); }, { key: legacyKey, legacy });
    await auditRollbackStorage(page, withoutEnumeration);
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
    const actualDatabases = () => page.evaluate(() => window.listActualRollbackDatabases());
    expect(await actualDatabases()).toEqual([]);
    await page.getByText('Layout backup', { exact: true }).click();
    await page.getByRole('button', { name: savedDevice, exact: true }).click();
    await expect(page.getByText(/No saved device layout for this page/)).toBeVisible();
    expect(await exportPageLayout(page, currentView)).toMatchObject({ cards: [{ key: 'simple:legacy', x: 125, y: -48, pinned: true }], camera: { cx: 7, cy: 5, scale: 0.9 } });
    expect(await actualDatabases()).toEqual([]);
    expect(await page.evaluate(key => sessionStorage.getItem(key), legacyKey)).toBe(legacy);
    expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual(withoutEnumeration ? ['open:existing', 'upgradeneeded'] : []);
  });
}

test('remembered mode retains pending pins with no observations after authoritative absence', async ({ page }) => {
  await navigate(page);
  await page.evaluate(async (path) => {
    const store = window.rememberedFixture.store(path);
    await store.read();
    await store.commit(0, { positions: new Map([['simple:notyetseen', { x: 570, y: 81, pinned: true }]]) });
  }, TOPOLOGY);
  const network = await wireFixture(page, {});
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await expect.poll(async () => (await scene(page)).cards.length).toBe(2);
  expect(await exportPageLayout(page, 'Export layout')).toMatchObject({ cards: expect.arrayContaining([{ key: 'simple:notyetseen', x: 570, y: 81, pinned: true }]) });
  await navigate(page);
  expect(await page.evaluate(async (path) => (await window.rememberedFixture.store(path).read()).layout?.cards.get('simple:notyetseen'), TOPOLOGY))
    .toEqual({ x: 570, y: 81, pinned: true });
});

test('rollback offers v1 separately when an existing database has no layout in this scope without migrating it', async ({ page }) => {
  await navigate(page);
  await page.evaluate(async () => {
    const store = window.rememberedFixture.store('/other-topology.html');
    await store.read();
    await store.commit(0, { positions: new Map([['simple:otherpage', { x: 55, y: 16, pinned: true }]]) });
    const id = 'n-' + [...JSON.stringify(['node', 'simple:thispage'])].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    sessionStorage.setItem('nodel.topology-canvas.layout.v1:/topology-canvas.html', JSON.stringify({ version: 1, cards: [[id, 825, 900, true]] }));
  });
  await auditRollbackStorage(page);
  const failed = await wireFixture(page, { failInventory: true });
  failed.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
  await page.getByText('Layout backup', { exact: true }).click();
  await page.getByRole('button', { name: savedDevice, exact: true }).click();
  await expect(page.getByText(/No saved device layout for this page/)).toBeVisible();
  expect(await exportPageLayout(page, currentView)).toMatchObject({ cards: [{ key: 'simple:thispage', x: 825, y: 900, pinned: true }] });
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual(['open:existing', 'tx:readonly', 'section:layout']);
  // The normal store reader intentionally migrates legacy layouts; remove the
  // fixture input before probing the post-export durable revision.
  await page.evaluate(() => { sessionStorage.removeItem('nodel.topology-canvas.layout.v1:/topology-canvas.html'); });
  await navigate(page);
  expect(await page.evaluate(async (path) => (await window.rememberedFixture.store(path).read()).revision, TOPOLOGY)).toBe(0);
});

for (const connected of [true, false]) test(`450-card history paints first with ${connected ? 'visible' : 'only offscreen'} wires before delayed REST`, async ({ page }) => {
  await navigate(page);
  const seeded = await page.evaluate(async ({ path, connected }) => {
    const store = window.rememberedFixture.store(path);
    await store.read();
    const rows = Array.from({ length: 450 }, (_, i) => ({ key: `simple:node${i}`, name: `Node${i}`, lastSeenAt: 1 }));
    const wires: Model.RememberedAssignment[] = Array.from({ length: 700 }, (_, i) => {
      // The connected fixture exposes more ready assignments than the startup
      // cap. The sparse viewport has cards but no ink to wait for in that layer.
      const owner = connected && i < 40 ? i % 8 : 8 + (i % 442);
      const target = connected && i < 40 ? (i + 1) % 8 : 8 + ((i + 1) % 442);
      return { ownerKey: rows[owner]!.key, kind: i % 2 ? 'action' : 'event', alias: `Alias${i}`,
        targetKey: rows[target]!.key, endpoint: `Port${i}` };
    });
    return store.commit(0, { cards: new Map(rows.map(row => [row.key, row])),
      assignments: new Map(wires.map(row => [JSON.stringify(['binding', row.ownerKey, row.kind, `simple:${row.alias.toLowerCase()}`]), row])),
      positions: new Map(rows.map(({ key }, i) => [key, {
        x: i < 8 ? 70 + i % 4 * 320 : 5_000 + i * 365, y: i < 8 ? 150 + Math.floor(i / 4) * 200 : 5_000, pinned: true
      }])), camera: { cx: 450, cy: 290, scale: 0.6 } });
  }, { path: TOPOLOGY, connected });
  expect(seeded.status).toBe('committed');
  const network = await wireFixture(page, { failInventory: true });
  const responses: string[] = [];
  page.on('response', response => { if (/^\/REST(?:\/|$)/u.test(new URL(response.url()).pathname)) responses.push(response.url()); });
  await page.addInitScript(() => {
    // Capture the actual canvas synchronously at the map-paint mark, before a
    // later hydration frame can add shapes or change the backing pixels.
    const mark = performance.mark.bind(performance);
    performance.mark = (name, options) => {
      const entry = mark(name, options);
      if (name !== 'topology:first-map-painted') return entry;
      const stage = (window as Window & { Konva?: { stages: (NativeShape & {
        findOne(selector: string): { getNativeCanvasElement(): HTMLCanvasElement } | undefined;
      })[] } }).Konva?.stages[0];
      const wires = stage?.find('.topology-wire') ?? [];
      const cards = stage?.find('.topology-card').map(card => card.find('Text')[0]?.text()) ?? [];
      const canvas = stage?.findOne('.wires')?.getNativeCanvasElement();
      const alpha = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      let wirePixels = 0;
      for (let i = 3; alpha && i < alpha.length; i += 4) if (alpha[i]! > 16) wirePixels++;
      mark('test:remembered-first-map', { detail: {
        cards, wires: wires.length, historical: wires.filter(wire => wire.getAttr('historical') === true).length, wirePixels,
        populated: performance.getEntriesByName('topology:first-populated-draw').length > 0
      } });
      return entry;
    };
  });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await page.waitForFunction(() => performance.getEntriesByName('test:remembered-first-map').length > 0);
    expect(responses).toEqual([]);
    const proof = await page.evaluate(() => (performance.getEntriesByName('test:remembered-first-map')[0] as PerformanceMark).detail as
      { cards: string[]; wires: number; historical: number; wirePixels: number; populated: boolean });
    expect([...proof.cards].sort()).toEqual(Array.from({ length: 8 }, (_, index) => `Node${index}`));
    expect(proof.wires).toBe(connected ? 32 : 0);
    expect(proof.historical).toBe(proof.wires);
    if (connected) expect(proof.wirePixels).toBeGreaterThan(0);
    else expect(proof.wirePixels).toBe(0);
    expect(proof.populated).toBe(true);
  } finally { network.unlock(); }
  await expect(page.locator('[data-fixture-summary]')).toContainText('700 last-known wires');
  expect([...network.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
});

async function install(page: Page): Promise<void> {
  const root = '/src/experiments/konva-canvas/remembered-map-';
  await page.evaluate(async (base) => {
    const storage = await import(`${base}adapter.ts`) as typeof Adapter;
    const { RememberedMapStore } = await import(`${base}store.ts`) as typeof Store;
    const { rememberedMapScope, legacyRememberedReader } = await import(`${base}model.ts`) as typeof Model;
    const { RememberedMapWriter } = await import(`${base}writer.ts`) as typeof Writer;
    window.rememberedFixture = {
      rows: storage.REMEMBERED_DB_ROWS, dbName: storage.REMEMBERED_DB_NAME,
      writer: (store, revision, source) => new RememberedMapWriter(store, revision, () => undefined, 350, 1_000, source),
      store(pathname) {
        const scope = rememberedMapScope(pathname);
        return new RememberedMapStore(scope, storage.createIndexedDbRememberedAdapter(), legacyRememberedReader(scope, () => sessionStorage));
      }
    };
  }, root);
}

async function navigate(page: Page, scope = 'shared'): Promise<void> {
  await page.goto(`${origin}/remembered-fixture/${scope}`);
  await install(page);
}

test('persists through reload and new pages, reads bounded pages, and rejects a concurrent stale tab', async ({ page, context }) => {
  const unexpected: string[] = [];
  context.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/REST')) unexpected.push(request.url()); });
  const second = await context.newPage();
  await Promise.all([navigate(page), navigate(second)]);
  const results = await Promise.all([page, second].map((tab, i) => tab.evaluate(async (value) => {
    const store = window.rememberedFixture.store(location.pathname);
    await store.read();
    return store.commit(0, {
      positions: new Map([['simple:alpha', { x: value, y: 1, pinned: true }]]),
      cards: new Map(Array.from({ length: 270 }, (_, index) => [`simple:node${index}`, { key: `simple:node${index}`, name: `node${index}`, lastSeenAt: 1 }]))
    });
  }, i + 5)));
  expect(results.map((r) => r.status).sort()).toEqual(['committed', 'conflict']);
  await second.reload();
  await install(second);
  const afterReload = await second.evaluate(async () => {
    // Exercise the paired-request fallback against the same real multi-page data.
    Object.defineProperty(IDBObjectStore.prototype, 'getAllRecords', { value: undefined, configurable: true });
    const { layout, observations, revision, warnings } = await window.rememberedFixture.store(location.pathname).read();
    return { pin: layout?.cards.get('simple:alpha'), count: observations?.cards.length, revision, warnings };
  });
  expect(afterReload).toEqual({ pin: { x: results[0]?.status === 'committed' ? 5 : 6, y: 1, pinned: true }, count: 270, revision: 1, warnings: [] });
  const otherPage = await context.newPage();
  await navigate(otherPage, 'other');
  const scopes = await otherPage.evaluate(async () => {
    const other = await window.rememberedFixture.store(location.pathname).read();
    const shared = await window.rememberedFixture.store('/remembered-fixture/shared').read();
    return [other.revision, other.observations?.cards.length, shared.revision, shared.observations?.cards.length];
  });
  expect(scopes).toEqual([0, 0, 1, 270]);
  expect(unexpected).toEqual([]);
});

test('rolls back a real IDB transaction when evidence is revoked, then recovers a corrupt section independently', async ({ page }) => {
  await navigate(page, 'rollback');
  const values = await page.evaluate(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    const a = { key: 'simple:alpha', name: 'Alpha', lastSeenAt: 1 };
    const b = { key: 'simple:beta', name: 'Beta', lastSeenAt: 1 };
    const wire = { ownerKey: a.key, targetKey: b.key, kind: 'event', alias: 'Observe', endpoint: 'Triggered' } as const;
    const id = JSON.stringify(['binding', a.key, 'event', 'simple:observe']);
    await store.read();
    const first = await store.commit(0, { positions: new Map([[b.key, { x: 3, y: 4, pinned: true }]]),
      cards: new Map([[a.key, a], [b.key, b]]), assignments: new Map([[id, wire]]) });
    const revoke = new AbortController();
    let checks = 0;
    const forgotten = await store.forget(1, { key: b.key, signal: revoke.signal, check() {
      // The first check runs at the store. The second is inside the actual IDB transaction.
      if (++checks === 2) queueMicrotask(() => revoke.abort());
      return true;
    } });
    const after = await store.read();
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(window.rememberedFixture.dbName);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(window.rememberedFixture.rows, 'readwrite');
        tx.objectStore(window.rememberedFixture.rows).delete([JSON.stringify([location.pathname, 'real']), 'cards', b.key]);
        tx.onabort = () => { db.close(); reject(tx.error); };
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    });
    const corrupted = await store.read();
    const cleared = await store.clear(1);
    const empty = await store.read();
    return { first, forgotten, retained: { pin: after.layout?.cards.get(b.key), cards: after.observations?.cards.length,
      wires: after.observations?.assignments.length, revision: after.revision }, corrupted: { pin: corrupted.layout?.cards.get(b.key),
      observations: corrupted.observations, warnings: corrupted.warnings }, cleared,
      empty: { cards: empty.observations?.cards.length, layout: empty.layout?.cards.size, revision: empty.revision } };
  });
  expect(values).toMatchObject({ first: { status: 'committed', revision: 1 }, forgotten: { status: 'obsolete' },
    retained: { pin: { x: 3, y: 4, pinned: true }, cards: 2, wires: 1, revision: 1 },
    corrupted: { pin: { x: 3, y: 4, pinned: true }, warnings: [{ section: 'observations', code: 'invalid' }] },
    cleared: { status: 'committed', revision: 2 }, empty: { cards: 0, layout: 0, revision: 2 } });
  expect(values.corrupted.observations).toBeUndefined();
});

test('offline tabs replay unchanged layout without a revision race; import includes staged layout in its CAS', async ({ page, context }) => {
  const second = await context.newPage();
  await Promise.all([navigate(page, 'offline-cas'), navigate(second, 'offline-cas')]);
  await context.setOffline(true);
  await page.evaluate(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    await store.read();
    await store.commit(0, { positions: new Map([['simple:loaded', { x: 1, y: 1, pinned: true }]]) });
  });
  const restore = (tab: Page) => tab.evaluateHandle(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    const read = await store.read();
    const writer = window.rememberedFixture.writer(store, read.revision!);
    writer.stage(writer.source.capture(), { positions: read.layout!.cards });
    await writer.flush();
    return writer;
  });
  const [first, stale] = await Promise.all([restore(page), restore(second)]);
  expect(await first.evaluate(w => w.revision)).toBe(1);
  expect(await stale.evaluate(w => w.revision)).toBe(1);
  const applied = await first.evaluate(async w => {
    const pin = (x: number) => ({ x, y: 2, pinned: true });
    w.stage(w.source.capture(), { positions: new Map([['simple:pin', pin(2)], ['simple:loaded', pin(3)]]), camera: { cx: 5, cy: 6, scale: 1 } });
    const result = await w.mergeLayout(1, { cards: new Map([['simple:loaded', pin(4)]]) });
    w.dispose(); // Nothing may depend on a subsequent debounce/flush.
    const { revision, layout } = await window.rememberedFixture.store(location.pathname).read();
    return { result, revision, xs: [layout?.cards.get('simple:pin')?.x, layout?.cards.get('simple:loaded')?.x], camera: layout?.camera };
  });
  expect(applied).toEqual({ result: { status: 'committed', revision: 2 }, revision: 2, xs: [2, 4], camera: { cx: 5, cy: 6, scale: 1 } });
  expect(await stale.evaluate(w => w.mergeLayout(1, { cards: new Map() }))).toEqual({ status: 'conflict' });
});

for (const barrier of ['import after quota', 'immediate forget'] as const) {
  test(`settled drag survives ${barrier} and immediate reload`, async ({ page }) => {
    await navigate(page, 'unacked');
    const modules = { view: '/src/experiments/konva-canvas/remembered-view-state.ts', store: '/src/experiments/konva-canvas/remembered-map-store.ts' };
    const result = await page.evaluate(async ({ modules, barrier }) => {
      const { RememberedViewState } = await import(modules.view) as typeof ViewState;
      const { RememberedMapStore } = await import(modules.store) as typeof Store;
      const store = window.rememberedFixture.store(location.pathname);
      const pin = (x: number) => ({ x, y: 1, pinned: true });
      const a = 'simple:alpha', b = 'simple:beta';
      await store.read();
      await store.commit(0, { positions: new Map([[a, pin(1)], [b, pin(2)]]), cards: new Map([[b, { key: b, name: 'Beta', lastSeenAt: 1 }]]) });
      const state = new RememberedViewState();
      await state.read(new AbortController().signal);
      state.placed(a, pin(50), true);
      state.setCamera({ cx: 7, cy: 8, scale: 1 }, true);
      state.operatorSettled();
      if (barrier === 'import after quota') {
        const failed = new Promise<void>((resolve) => state.onChange(() => { if (state.message.includes('quota')) resolve(); }));
        // Inject exactly one failed background result; barrier and readbacks use real IndexedDB.
        const commit = RememberedMapStore.prototype.commit;
        RememberedMapStore.prototype.commit = () => {
          RememberedMapStore.prototype.commit = commit;
          return Promise.resolve({ status: 'failed', warning: { section: 'storage', code: 'quota' } });
        };
        state.flush();
        await failed;
        if ((await store.read()).layout?.cards.get(a)?.x !== 1) throw new Error('Failed save changed durable layout');
      }
      const saved = barrier === 'import after quota' ? await state.apply(state.version, { cards: new Map([[b, pin(75)]]) })
        : await state.forget({ key: b, check: () => true });
      state.dispose(); // No debounce or lifecycle flush can rescue a lost edit.
      const read = await store.read();
      return { saved, a: read.layout?.cards.get(a)?.x, b: read.layout?.cards.get(b)?.x ?? null, camera: read.layout?.camera?.cx };
    }, { modules, barrier });
    const b = barrier === 'import after quota' ? 75 : null;
    expect(result).toEqual({ saved: { status: 'committed', revision: 2 }, a: 50, b, camera: 7 });
    await page.reload();
    const recovered = await page.evaluate(async (module) => {
      const { RememberedViewState } = await import(module) as typeof ViewState;
      const state = new RememberedViewState();
      await state.read(new AbortController().signal);
      const { cards, camera } = state.snapshot();
      state.dispose();
      return [cards.get('simple:alpha')?.x, cards.get('simple:beta')?.x ?? null, camera?.cx];
    }, modules.view);
    expect(recovered).toEqual([50, b, 7]);
  });
}

test('flush drains a second real IDB batch and source epochs fence forget, import and clear', async ({ page }) => {
  await navigate(page, 'epochs');
  const outcome = await page.evaluate(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    const revision = (await store.read()).revision!;
    const writer = window.rememberedFixture.writer(store, revision);
    const saved = (x: number) => ({ x, y: 3, pinned: true });
    const a = { key: 'simple:alpha', name: 'Alpha', lastSeenAt: 1 };
    const b = { key: 'simple:beta', name: 'Beta', lastSeenAt: 1 };
    const w = { ownerKey: a.key, targetKey: b.key, kind: 'event', alias: 'Observe', endpoint: 'Ready' } as const;
    const id = JSON.stringify(['binding', a.key, 'event', 'simple:observe']);
    const epoch = writer.source.capture();
    writer.stage(epoch, { cards: new Map([[a.key, a]]) });
    const first = writer.flush();
    const delayed = { cards: new Map([[b.key, b]]), positions: new Map([[b.key, saved(12)]]), assignments: new Map([[id, w]]) };
    writer.stage(epoch, delayed);
    await writer.flush(); // Invoked while first is in flight. Must include Beta and its assignment.
    await first;
    const afterFlush = await store.read();
    const forgetting = writer.forget({ key: b.key, check: () => true });
    writer.stage(epoch, { positions: new Map([[a.key, saved(5)], [b.key, saved(99)]]) });
    await writer.flush(); // Before the IDB forget completes: save Alpha, never resurrect Beta.
    const forgot = await forgetting;
    const staleForget = writer.stage(epoch, delayed);
    const afterForget = await store.read();
    const genuineEpoch = writer.source.capture();
    const fresh = writer.stage(genuineEpoch, { ...delayed, cards: new Map([[b.key, { ...b, lastSeenAt: 9 }]]) });
    await writer.flush();
    const afterFresh = await store.read();
    const imported = await writer.mergeLayout(writer.revision, { cards: new Map([[b.key, saved(88)]]) });
    const staleImport = writer.stage(genuineEpoch, delayed);
    await writer.flush();
    const afterImport = await store.read();
    const oldClear = writer.source.capture();
    const cleared = await writer.clear();
    const replacement = window.rememberedFixture.writer(store, writer.revision, writer.source);
    const staleClear = replacement.stage(oldClear, delayed);
    await replacement.flush();
    const afterClear = await store.read();
    writer.dispose();
    replacement.dispose();
    return {
      flushed: [afterFlush.layout?.cards.get(b.key)?.x, afterFlush.observations?.assignments.length],
      forgot: forgot.status, staleForget, forgotten: [afterForget.layout?.cards.get(a.key)?.x, afterForget.layout?.cards.has(b.key), afterForget.observations?.assignments.length], fresh,
      freshTime: afterFresh.observations?.cards.find((card) => card.key === b.key)?.lastSeenAt, imported: imported.status, staleImport,
      importedX: afterImport.layout?.cards.get(b.key)?.x, cleared: cleared.status, staleClear, empty: afterClear.observations?.cards.length
    };
  });
  expect(outcome).toEqual({ flushed: [12, 1], forgot: 'committed', staleForget: false, forgotten: [5, false, 0], fresh: true, freshTime: 9,
    imported: 'committed', staleImport: false, importedX: 88, cleared: 'committed', staleClear: false, empty: 0 });
});

test('migrates a layout without creating evidence and keeps it across a browser process restart', async () => {
  const profile = test.info().outputPath('chromium-profile');
  const browser = await chromium.launchPersistentContext(profile);
  try {
    const page = browser.pages()[0]!;
    await navigate(page, 'restart');
    const initial = await page.evaluate(async () => {
      const tuple = JSON.stringify(['node', 'simple:alpha']);
      const id = 'n-' + [...tuple].map((char) => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
      const key = `nodel.topology-canvas.layout.v1:${location.pathname}`;
      const raw = JSON.stringify({ version: 1, cards: [[id, 71, -3, true]] });
      sessionStorage.setItem(key, raw);
      const result = await window.rememberedFixture.store(location.pathname).read();
      return { revision: result.revision, pin: result.layout?.cards.get('simple:alpha'), cards: result.observations?.cards.length,
        originalUntouched: sessionStorage.getItem(key) === raw };
    });
    expect(initial).toEqual({ revision: 1, pin: { x: 71, y: -3, pinned: true }, cards: 0, originalUntouched: true });
  } finally { await browser.close(); }
  const restarted = await chromium.launchPersistentContext(profile);
  try {
    const page = restarted.pages()[0]!;
    await navigate(page, 'restart');
    expect(await page.evaluate(async () => {
      const result = await window.rememberedFixture.store(location.pathname).read();
      return [result.revision, result.layout?.cards.get('simple:alpha')?.x, result.observations?.cards.length, result.warnings];
    })).toEqual([1, 71, 0, []]);
  } finally { await restarted.close(); }
});

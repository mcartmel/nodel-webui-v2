import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import type * as Adapter from '../src/experiments/konva-canvas/remembered-map-adapter';
import type * as Journal from '../src/experiments/konva-canvas/remembered-edit-journal';
import type * as Model from '../src/experiments/konva-canvas/remembered-map-model';
import type * as PresenceStore from '../src/experiments/konva-canvas/remembered-presence-store';
import type * as Store from '../src/experiments/konva-canvas/remembered-map-store';
import type * as Writer from '../src/experiments/konva-canvas/remembered-map-writer';
import type * as ViewState from '../src/experiments/konva-canvas/remembered-view-state';
import type * as FootprintPreferences from '../src/experiments/konva-canvas/footprint-preferences';
import type * as PortableCodec from '../src/experiments/konva-canvas/portable-layout-codec';
import type * as Refresh from '../src/experiments/konva-canvas/topology-refresh';
import type * as TopologyHost from '../src/experiments/konva-canvas/topology-host';
import type { RememberedRouteGeometry } from '../src/experiments/konva-canvas/remembered-route-geometry';

let vite: ViteDevServer;
let http: Server;
let origin: string;
let cacheDir: string;
async function awaitDirectWires(page: Page, wires: number) {
  const stage = page.locator('.canvas-stage');
  await expect(stage).toHaveAttribute('data-route-ready', 'true');
  await expect(stage).toHaveAttribute('data-route-status', new RegExp(`"pending":0,.*"mounted":${wires},`));
  await expect.poll(async () => (await scene(page)).wires.length).toBe(wires);
}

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
    layoutDialogAudit: string[];
    layoutFocusAudit: string[];
    heldLayoutTransaction?: { started: boolean; finished: string; release(): void };
    layoutRefreshApplications: number[];
    layoutHost?: TopologyHost.TopologyMount;
  }
}

async function auditLayoutInteraction(page: Page) {
  await page.evaluate(() => {
    const dialogs = window.layoutDialogAudit = [] as string[];
    const focus = window.layoutFocusAudit = [] as string[];
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { dialogs.push('showModal'); showModal.call(this); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, value?: string) { dialogs.push('close'); close.call(this, value); };
    new MutationObserver(records => {
      for (const record of records) if (record.target instanceof HTMLDialogElement) dialogs.push('open attribute changed');
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    for (const event of ['focusin', 'focusout']) document.addEventListener(event, e => {
      if (e.target instanceof HTMLElement) focus.push(`${event}:${e.target.getAttribute('aria-label') ?? e.target.className ?? e.target.tagName}`);
    });
  });
}

// Hold at the final active request, not by adding work behind commit(), which
// would complete as soon as its existing requests drained. For the already
// committed freeze/ack case, hold delivery of the actual completion instead.
async function holdLayoutTransaction(page: Page, afterCommit = false, sizeOnly = false, onlyTable = sizeOnly ? 'sizes' : undefined) {
  await page.evaluate(async ({ afterCommit, onlyTable }) => {
    const module = '/src/experiments/konva-canvas/remembered-map-adapter.ts';
    const { REMEMBERED_DB_NAME, REMEMBERED_DB_ROWS } = await import(module) as typeof Adapter;
    let hold = true;
    let deliver: (() => void) | undefined;
    const gate = window.heldLayoutTransaction = { started: false as boolean, finished: '', release: () => { hold = false; deliver?.(); } };
    const transaction = IDBDatabase.prototype.transaction;
    const get = IDBObjectStore.prototype.get;
    let held: IDBTransaction | undefined, meta = 0;
    IDBObjectStore.prototype.get = function (key) {
      const req = get.call(this, key);
      if (!afterCommit && this.transaction === held && Array.isArray(key) && key[1] === 'meta' && ++meta === 2) {
        req.addEventListener('success', event => {
          if (!hold) return;
          event.stopImmediatePropagation();
          const continueWhenReleased = () => {
            if (hold) get.call(this, ['layout-test-keepalive']).onsuccess = continueWhenReleased;
            else req.onsuccess?.call(req, event);
          };
          continueWhenReleased();
        });
      }
      return req;
    };
    const capture = (tx: IDBTransaction) => {
      if (!gate.started) {
        gate.started = true;
        held = tx;
        const complete = (event: Event) => {
          gate.finished = 'complete';
          if (!afterCommit || !hold) return;
          event.stopImmediatePropagation();
          deliver = () => { tx.oncomplete?.call(tx, event); };
        };
        if (onlyTable && afterCommit) {
          const publish = tx.oncomplete;
          tx.oncomplete = event => {
            gate.finished = 'complete';
            if (hold) deliver = () => { publish?.call(tx, event); };
            else publish?.call(tx, event);
          };
        } else tx.addEventListener('complete', complete);
        tx.addEventListener('abort', () => { gate.finished = 'abort'; });
        if (!tx.objectStoreNames.contains(REMEMBERED_DB_ROWS)) throw new Error('Expected remembered v2 rows');
      }
    };
    const put = IDBObjectStore.prototype.put;
    if (onlyTable) IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.transaction.db.name === REMEMBERED_DB_NAME && Array.isArray(key) && key[1] === onlyTable) capture(this.transaction);
      return put.call(this, value, key);
    };
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, names, mode, options) {
      const tx = transaction.call(this, names, mode, options);
      if (!onlyTable && this.name === REMEMBERED_DB_NAME && mode === 'readwrite') capture(tx);
      return tx;
    };
  }, { afterCommit, onlyTable });
  return {
    started: () => page.evaluate(() => window.heldLayoutTransaction?.started),
    finished: () => page.evaluate(() => window.heldLayoutTransaction?.finished),
    release: () => page.evaluate(() => window.heldLayoutTransaction?.release())
  };
}

test.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'konva-remembered-vite-'));
  vite = await createServer({
    configFile: 'vite.konva.config.ts', cacheDir, mode: 'konva-preview-test', server: { middlewareMode: true, hmr: false },
    // Scan the real entry and its dynamic imports so Vite prebundles the
    // toolbar and inspector's CommonJS icon subpaths as well as Konva.
    optimizeDeps: { entries: ['topology-canvas.html', 'nodes.html'] }, plugins: [{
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
  try {
    await Promise.all([vite?.close(), http && new Promise<void>((resolve) => { http.close(() => resolve()); })]);
  } finally {
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  }
});

const TOPOLOGY = '/topology-canvas.html';
const LEGACY_KEY = `nodel.topology-canvas.layout.v1:${TOPOLOGY}`;
const OWNER = 'simple:owner', OLD = 'simple:oldpeer', NEW = 'simple:newpeer';

async function openMoreTools(page: Page) {
  const more = page.locator('[data-more-tools]');
  await expect(more).toBeEnabled({ timeout: 15_000 });
  await expect(more).toHaveClass(/nodel-button/u, { timeout: 15_000 });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-more-popover]')).toBeVisible();
}

async function openPortableLayoutControls(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Import / export layout', exact: true });
  if (await dialog.isVisible()) return dialog;
  await openMoreTools(page);
  await page.locator('[data-layout-files]').click();
  await expect(dialog).toBeVisible();
  await expect(page.locator('[data-more-popover]')).toBeHidden();
  return dialog;
}

async function closePortableLayoutControls(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Import / export layout', exact: true });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-more-tools]')).toBeFocused();
}

function bindingList(page: Page, node: string) {
  return page.getByRole('dialog', { name: `Bindings ${node}`, exact: true });
}

function bindingDetails(page: Page, node: string) {
  return page.getByRole('dialog', { name: `Binding details ${node}`, exact: true });
}

async function openNodeMenu(panel: Locator) {
  const menu = panel.getByRole('button', { name: 'Node menu', exact: true });
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
}

async function openCardSize(panel: Locator) {
  await openNodeMenu(panel);
  const size = panel.getByRole('button', { name: 'Card size', exact: true });
  if (await size.getAttribute('aria-expanded') !== 'true') await size.click();
  await expect(size).toHaveAttribute('aria-expanded', 'true');
}

async function expectCachedPowerDetails(page: Page) {
  const panel = bindingDetails(page, 'Owner');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Action · calls');
  await expect(panel.getByRole('heading', { name: 'Power', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Locate / })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Follow Old Peer', exact: true })).toBeVisible();
  await expect(panel.getByText('Last-known, unconfirmed', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Node menu' })).toHaveCount(0);
}

async function selectSoftStyle(page: Page) {
  const view = page.getByRole('button', { name: 'View', exact: true });
  await expect(view).toBeEnabled({ timeout: 15_000 });
  await view.click();
  const soft = page.locator('[data-direct-style][value="soft"]');
  if (!(await soft.isChecked())) {
    await page.getByRole('button', { name: 'More styles' }).click();
    await soft.check();
  }
}

function rememberedHitPaths(tab: Page) {
  return tab.evaluate(() => {
    type NativeWire = NativeShape & { hitFunc(): (ctx: unknown, shape: NativeWire) => void };
    const stage = (window as unknown as { Konva: { stages: NativeShape[] } }).Konva.stages[0]!;
    return Object.fromEntries((stage.find('.topology-wire') as NativeWire[]).map(wire => {
      const paths: number[][] = [], noop = () => undefined;
      wire.hitFunc().call(wire, { beginPath: noop, moveTo: (...point: number[]) => paths.push(point), lineTo: (...point: number[]) => paths.push(point),
        closePath: noop, strokeShape: noop, fillShape: noop, bezierCurveTo: (...points: number[]) => paths.push(points) }, wire);
      return [wire.id(), paths];
    }));
  });
}

test('portable v2 preserves exact, missing and retargeted hints without matching them', async ({ page, context }) => {
  const helper = await context.newPage();
  await navigate(helper);
  const payload = await helper.evaluate(async () => {
    const codec = '/src/experiments/konva-canvas/portable-layout-codec.ts', model = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const { encodePortableLayoutAsync } = await import(codec) as typeof PortableCodec;
    const { canonicalRouteIdentity, assignmentKey, rememberRepresentation, routeFingerprintInput } = await import(model) as typeof Model;
    const cards = new Map<string, { x: number; y: number; pinned: boolean }>([
      ['simple:publisher', { x: 100, y: 300, pinned: true }], ['simple:subscriber', { x: 760, y: 300, pinned: true }],
      ['simple:focus', { x: 100, y: 590, pinned: true }], ['simple:oldtarget', { x: 760, y: 590, pinned: true }],
      ['simple:newtarget', { x: 845, y: 680, pinned: true }], ['simple:blocker', { x: 390, y: 128, pinned: true }],
      ['simple:absent', { x: 100, y: 865, pinned: true }]
    ]);
    const rows: Model.RememberedAssignment[] = [
      { ownerKey: 'simple:subscriber', kind: 'event', alias: 'Observe', targetKey: 'simple:publisher', endpoint: 'Ready' },
      { ownerKey: 'simple:focus', kind: 'action', alias: 'Power', targetKey: 'simple:oldtarget', endpoint: 'Run' },
      { ownerKey: 'simple:absent', kind: 'action', alias: 'AbsentAlias', targetKey: 'simple:oldtarget', endpoint: 'Run' }
    ];
    const sizes = new Map<string, Model.RememberedSize>();
    for (let i = 0; i < 600; ++i) {
      const key = `simple:later${i}`;
      cards.set(key, { x: 1540 + i * 260, y: 1000, pinned: i % 2 === 0 });
      sizes.set(key, i % 2 ? { mode: 'expand' } : { mode: 'compact', compactRows: { left: 1, right: 0 } });
    }
    const event = { version: 1 as const, family: 'corridor' as const,
      source: { point: { x: 318, y: 399 }, side: 'right' as const }, target: { point: { x: 760, y: 399 }, side: 'left' as const },
      sourceLead: { x: 342, y: 399 }, targetLead: { x: 736, y: 399 },
      bends: [{ x: 365, y: 399 }, { x: 365, y: 180 }, { x: 690, y: 180 }, { x: 690, y: 399 }] };
    const routes = new Map(rows.map(row => [assignmentKey(row), { ...canonicalRouteIdentity(row)!, geometry: event }]));
    const eventIdentity = canonicalRouteIdentity(rows[0]!)!;
    const representation = rememberRepresentation(eventIdentity, 'flag');
    const backup = { cards, sizes, routes, representations: new Map([[routeFingerprintInput(eventIdentity), representation]]),
      camera: { cx: 560, cy: 438, scale: .75 } };
    const raw = await encodePortableLayoutAsync(backup, '/topology-canvas.html');
    return { raw: JSON.stringify({ ...JSON.parse(raw) as object, wireStyle: 'curved' }), eventFingerprint: representation.fingerprint };
  });
  const read = () => helper.evaluate(async path => {
    const { layout, observations } = await window.rememberedFixture.store(path).read();
    return { accepted: [...layout?.routes?.keys() ?? []], pending: [...layout?.pendingRoutes?.keys() ?? []], sizes: layout?.sizes?.size,
      representations: [...layout?.representations?.keys() ?? []], pendingRepresentations: [...layout?.pendingRepresentations?.keys() ?? []],
      observedWires: observations?.assignments.length ?? 0 };
  }, TOPOLOGY);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    await gate;
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') await route.fulfill({ json: { nodes: { Subscriber: {}, Publisher: {}, Focus: {}, OldTarget: {}, NewTarget: {}, Blocker: {} } } });
    else if (pathname === '/REST/nodeURLs') await route.fulfill({ json: [] });
    else await route.fulfill({ json: pathname.includes('/Subscriber/') ? { events: { Observe: { node: 'Publisher', event: 'Ready' } } }
      : pathname.includes('/Focus/') ? { actions: { Power: { node: 'NewTarget', action: 'Run' } } } : {} });
  });
  await page.addInitScript(() => localStorage.setItem(`nodel.konva.direct-style.v1:${location.origin}${location.pathname}`, 'soft'));
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`, { waitUntil: 'domcontentloaded' });
  await openPortableLayoutControls(page);
  await page.getByLabel('Import layout file').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(payload.raw) });
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toContainText('600 manual size overrides');
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toContainText('Legacy connection hints are kept for backup only (3 route hints, 1 representation hints).');
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toContainText('The legacy wire style in this file is ignored.');
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.getByText('Layout merge applied.', { exact: true })).toBeVisible();
  await expect(page.locator('[data-direct-style][value="soft"]')).toBeChecked();
  expect((await scene(page)).cards).toHaveLength(0);
  expect(await read()).toMatchObject({ accepted: [], sizes: 600 });
  await closePortableLayoutControls(page);
  release();
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 live wires');
  await awaitDirectWires(page, 2);
  await expect.poll(async () => (await read()).observedWires).toBe(2);
  expect(await read()).toMatchObject({ accepted: [], representations: [], pendingRepresentations: [payload.eventFingerprint] });
  const kept = (await read()).pending.sort();
  expect(kept).toHaveLength(3);
  expect((await scene(page)).cards.map(card => card.text[0])).not.toContain('Absent');
  // The portable file preserves missing and retargeted preferences as dormant
  // data; the direct renderer does not promise to enact those saved geometries.
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, route => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
  const reexport = await exportPageLayout(page, 'Export layout');
  expect(reexport.routes?.map(row => row.fingerprint)).toEqual(expect.arrayContaining(kept));
  expect(reexport.routes).toHaveLength(3);
  expect(reexport.representations).toEqual({ [payload.eventFingerprint]: { ownerKey: 'simple:subscriber', targetKey: 'simple:publisher', representation: 'flag' } });
  expect(reexport.sizes).toHaveLength(600);
  expect(reexport.wireStyle).toBeUndefined();

  // Updating a dormant entry with the same fingerprint replaces that row only.
  const event = reexport.routes!.find(row => row.fingerprint === payload.eventFingerprint)!;
  const revised = { ...event, geometry: { ...event.geometry, cornerRadius: 4 } };
  await awaitDirectWires(page, 2);
  const ink = await rememberedHitPaths(page);
  await openPortableLayoutControls(page);
  await page.getByLabel('Import layout file').setInputFiles({ name: 'revised.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    ...reexport, routes: [revised]
  })) });
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.getByText('Layout merge applied.', { exact: true })).toBeVisible();
  await closePortableLayoutControls(page);
  expect(await read()).toMatchObject({ accepted: [], pending: expect.arrayContaining(kept) });
  await awaitDirectWires(page, 2);
  expect(await rememberedHitPaths(page)).toEqual(ink);
  for (const name of ['Export layout', 'Export saved device layout']) {
    const backup = await exportPageLayout(page, name);
    expect(backup.routes).toHaveLength(3);
    expect(backup.routes?.filter(row => row.fingerprint === event.fingerprint)).toEqual([revised]);
  }
});

test('portable import quota failure leaves renderer, durable preferences and global style unchanged', async ({ page, context }) => {
  const observer = await context.newPage();
  await navigate(observer);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await selectSoftStyle(page);
  await page.keyboard.press('Escape');
  const disk = () => observer.evaluate(async path => {
    const { layout, revision } = await window.rememberedFixture.store(path).read();
    return { revision, cards: [...layout?.cards ?? []], sizes: [...layout?.sizes ?? []], camera: layout?.camera };
  }, TOPOLOGY);
  await openPortableLayoutControls(page);
  const baseline = await disk();
  const orphan = JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: [], sizes: [{ key: OWNER, mode: 'expand' }] });
  await page.getByLabel('Import layout file').setInputFiles({ name: 'orphan.json', mimeType: 'application/json', buffer: Buffer.from(orphan) });
  await expect(page.getByText('Import rejected: invalid preference.', { exact: true })).toBeVisible();
  expect(await disk()).toEqual(baseline);
  const file = { name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'nodel-topology-layout', version: 2,
    cards: [{ key: OWNER, x: 100, y: 200, pinned: true }, { key: NEW, x: 600, y: 200, pinned: false }], sizes: [{ key: OWNER, mode: 'expand' }],
    camera: { cx: 200, cy: 230, scale: .6 }, wireStyle: 'curved' })) };
  await page.getByLabel('Import layout file').setInputFiles(file);
  await expect(page.getByRole('button', { name: 'Apply merge' })).toBeEnabled();
  const before = await disk(), published = await scene(page);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    let puts = 0;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === 'layout' && ++puts === 2) {
        IDBObjectStore.prototype.put = original;
        throw new DOMException('Import quota', 'QuotaExceededError');
      }
      return original.call(this, value, key);
    };
  });
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toContainText('The legacy wire style in this file is ignored.');
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toBeHidden();
  const status = page.locator('[data-topology-layout-backup-root]').getByRole('status');
  await expect(status).toHaveText('Layout merge failed. The previous layout remains intact.');
  await expect(page.locator('[data-more-popover]')).toBeHidden();
  await expect(status).toBeVisible();
  await closePortableLayoutControls(page);
  await expect(page.locator('[data-direct-style][value="soft"]')).toBeChecked();
  expect(await disk()).toEqual(before);
  expect(await scene(page)).toEqual(published);
});

function portableFile(x: number) {
  return { name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'nodel-topology-layout', version: 2, cards: [{ key: OWNER, x, y: 150, pinned: true }],
    sizes: [{ key: OWNER, mode: 'custom', rows: 4 }]
  })) };
}

test('layout dialog keeps Apply open through real IndexedDB completion and publishes the imported size', async ({ page }) => {
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off`);
  await awaitDirectWires(page, 1);
  const before = await cardFootprint(page, 'Owner');
  const dialog = await openPortableLayoutControls(page);
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(70));
  const apply = dialog.getByRole('button', { name: 'Apply merge' });
  await expect(apply).toBeEnabled();
  await expect(dialog.getByRole('region', { name: 'Layout merge preview' })).toContainText('1 manual size overrides');
  await page.screenshot({ path: test.info().outputPath('import-preview.png') });
  const gate = await holdLayoutTransaction(page, true, false, 'sizes');
  try {
    await apply.click();
    await expect.poll(gate.finished).toBe('complete');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    expect(await cardFootprint(page, 'Owner')).toEqual(before);
  } finally { await gate.release(); }
  await expect(dialog.getByRole('status')).toHaveText('Layout merge applied.');
  await closePortableLayoutControls(page);
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 70, y: 150, height: 214 });
});

test('layout dialog rejects a stale preview after another tab commits', async ({ page, context }) => {
  (await wireFixture(page, {})).unlock();
  const writer = await context.newPage();
  await navigate(writer);
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off&refresh=off`);
  await awaitDirectWires(page, 1);
  const before = await cardFootprint(page, 'Owner');
  const dialog = await openPortableLayoutControls(page);
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(70));
  const apply = dialog.getByRole('button', { name: 'Apply merge' });
  await expect(apply).toBeEnabled();
  expect(await writer.evaluate(async ({ path, key }) => {
    const store = window.rememberedFixture.store(path), { revision } = await store.read();
    return (await store.commit(revision!, { positions: new Map([[key, { x: 470, y: 90, pinned: true }]]) })).status;
  }, { path: TOPOLOGY, key: OWNER })).toBe('committed');
  await apply.click();
  await expect(dialog.getByRole('status')).toHaveText(/Layout changed .* (no import was applied|Nothing was applied)/u);
  expect(await cardFootprint(page, 'Owner')).toEqual(before);
  expect(await writer.evaluate(async ({ path, key }) => (await window.rememberedFixture.store(path).read()).layout?.cards.get(key),
    { path: TOPOLOGY, key: OWNER })).toEqual({ x: 470, y: 90, pinned: true });
});

test('layout dialog suspension discards a native picker and drops reads from the retired input', async ({ page }) => {
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off&refresh=off`);
  await awaitDirectWires(page, 1);
  const visible = (shown: boolean) => page.evaluate(shown => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: !shown });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: shown ? 'visible' : 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, shown);
  let dialog = await openPortableLayoutControls(page);
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByLabel('Import layout file').click();
  const oldPicker = await chooser;
  await visible(false);
  await expect(page.locator('dialog[data-topology-layout-backup-root]')).toHaveCount(0);
  await visible(true);
  dialog = await openPortableLayoutControls(page);
  // Some browser versions refuse to target a detached input, others deliver
  // a change event to the retired element. Neither can stage a current import.
  await oldPicker.setFiles(portableFile(70)).catch(() => {});
  await expect(dialog.getByLabel('Import layout file')).toHaveValue('');
  await expect(dialog.getByRole('region', { name: 'Layout merge preview' })).toBeHidden();

  const releaseRead = 'release-layout-test-read';
  await page.evaluate(release => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = text;
      return new Promise<string>(resolve => {
        window.addEventListener(release, () => { void text.call(this).then(resolve); }, { once: true });
      });
    };
  }, releaseRead);
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(70));
  await expect(dialog.getByRole('status')).toContainText('Reading layout file');
  await visible(false);
  await expect(page.locator('dialog[data-topology-layout-backup-root]')).toHaveCount(0);
  await visible(true);
  dialog = await openPortableLayoutControls(page);
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(90));
  await expect(dialog.getByRole('button', { name: 'Apply merge' })).toBeEnabled();
  await page.evaluate(release => window.dispatchEvent(new Event(release)), releaseRead);
  await dialog.getByRole('button', { name: 'Apply merge' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Layout merge applied.');
  await closePortableLayoutControls(page);
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 90, y: 150 });
});

test('closing the layout dialog publishes each deferred refresh patch only once', async ({ page }) => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let ownerRead = 0;
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, 'New Peer': {} } } });
    if (pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
    if (pathname === '/nodes/Owner/REST/remote') {
      const next = ++ownerRead > 1;
      if (next) await hold;
      return route.fulfill({ json: { actions: { [next ? 'Refreshed' : 'Original']: { node: 'New Peer', action: 'Start' } } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off`);
  await awaitDirectWires(page, 1);
  // Wrap only the publication acknowledgement: exercise the real scheduler,
  // renderer and modal while observing if any deferred callback is duplicated.
  await page.evaluate(async path => {
    const { TopologyRefresh } = await import(path) as typeof Refresh;
    const refresh = TopologyRefresh.prototype.refresh;
    const applications = window.layoutRefreshApplications = [] as number[];
    TopologyRefresh.prototype.refresh = function (key) {
      TopologyRefresh.prototype.refresh = refresh;
      type Publish = (batch: { finish?: boolean }, current: () => boolean, applied: () => void) => void;
      const output = Reflect.get(this, 'output') as { publish: Publish };
      const publish = output.publish;
      output.publish = (batch, current, applied) => {
        const id = applications.push(0) - 1;
        publish(batch, current, () => { applications[id] = (applications[id] ?? 0) + 1; applied(); });
      };
      return refresh.call(this, key);
    };
  }, '/src/experiments/konva-canvas/topology-refresh.ts');
  try {
    await page.locator('[data-discovery-toggle]').click();
    await page.locator('[data-refresh-topology]').click();
    await expect.poll(() => ownerRead).toBe(2);
    await openPortableLayoutControls(page);
    release();
    const applications = () => page.evaluate(() => window.layoutRefreshApplications);
    const aliases = () => page.evaluate(() => {
      const stage = (window as unknown as { Konva: { stages: NativeShape[] } }).Konva.stages[0]!;
      return stage.find('.topology-wire').map(wire => wire.getAttr('bindingAlias'));
    });
    await expect.poll(applications).toContain(0);
    expect(await aliases()).toEqual(['Original']);
    await closePortableLayoutControls(page);
    // The renderer can keep last-known edges; the newly accepted edge must
    // appear only after the deferred patch is allowed to publish.
    await expect.poll(aliases).toContain('Refreshed');
    await expect.poll(async () => (await applications()).at(-1)).toBe(1);
    // Closing a second dialog must not acknowledge a previously drained entry.
    await openPortableLayoutControls(page);
    await closePortableLayoutControls(page);
    expect(Math.max(...await applications())).toBe(1);
  } finally { release(); }
});

for (const cached of [false, true]) test(`reconnect rejects a queued startup discovery ${cached ? 'cache handoff' : 'patch'} when a layout lease releases`, async ({ page }) => {
  await page.route(url => url.origin !== origin, route => route.abort());
  if (cached) await seedPreferencePair(page);
  let inventory = 0;
  let releaseInitial!: () => void, releaseReplacement!: () => void;
  const initial = new Promise<void>(resolve => { releaseInitial = resolve; });
  const replacement = new Promise<void>(resolve => { releaseReplacement = resolve; });
  await page.route(/\/REST(?:\/|$)/u, async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') return route.fulfill({ json: { nodes: cached ? {} : { Owner: {}, 'New Peer': {} } } });
    if (pathname === '/REST/nodeURLs') {
      if (++inventory === 1) {
        await initial;
        return route.fulfill({ json: [{ node: 'Obsolete', address: `${origin}/nodes/Obsolete/` }] });
      }
      await replacement;
      return route.fulfill({ json: [{ node: 'Current', address: `${origin}/nodes/Current/` }] });
    }
    return route.fulfill({ json: { actions: pathname === '/nodes/Owner/REST/remote' ? { Original: { node: 'New Peer', action: 'Start' } } : {}, events: {} } });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off&previewMs=0`);
  await awaitDirectWires(page, 1);
  await expect.poll(() => inventory).toBe(1);
  // Initial discovery sees the batch before the layout lease allows a scene
  // patch. Audit that handoff rather than waiting on network/timer guesses.
  await page.evaluate(async path => {
    const { TopologyRefresh } = await import(path) as typeof Refresh;
    const initial = TopologyRefresh.prototype.initial;
    const accepted = window.layoutRefreshApplications = [] as number[];
    TopologyRefresh.prototype.initial = function (batch) {
      if (batch.discoveries.some(({ owner }) => owner.name === 'Obsolete')) accepted.push(1);
      return initial.call(this, batch);
    };
  }, '/src/experiments/konva-canvas/topology-refresh.ts');
  const dialog = await openPortableLayoutControls(page);
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(70));
  const transaction = await holdLayoutTransaction(page, true, false, 'sizes');
  const names = async () => (await scene(page)).cards.map(card => card.text[0]);
  try {
    await dialog.getByRole('button', { name: 'Apply merge' }).click();
    await expect.poll(transaction.finished).toBe('complete');
    const toggle = page.locator('[data-discovery-toggle]');
    const prior = await toggle.getAttribute('aria-label');
    if (!cached) expect(prior).toMatch(/Discovery details: 2 nodes/u);
    releaseInitial();
    await expect.poll(() => page.evaluate(() => window.layoutRefreshApplications)).toContain(1);
    expect(await names()).not.toContain('Obsolete');
    expect(await toggle.getAttribute('aria-label')).toBe(prior);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await expect.poll(() => inventory).toBe(2);
    await transaction.release();
    await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 70, y: 150 });
    expect(await toggle.getAttribute('aria-label')).toBe(prior);
    expect(await names()).not.toContain('Obsolete');
    releaseReplacement();
    await expect.poll(names).toContain('Current');
    expect(await names()).not.toContain('Obsolete');
  } finally { releaseInitial(); releaseReplacement(); await transaction.release(); }
});

test('hosted layout dialog closes and discards an active read before a real remount', async ({ page }) => {
  (await wireFixture(page, {})).unlock();
  await page.route('**/topology-canvas.html?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/<script type="module" src="[^"]*\/preview-entry\.ts"><\/script>/u, '') });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off&refresh=off`);
  await page.evaluate(async path => {
    const { mountTopology } = await import(path) as typeof TopologyHost;
    window.layoutHost = mountTopology(document.querySelector('main')!);
  }, '/src/experiments/konva-canvas/topology-host.ts');
  await awaitDirectWires(page, 1);
  let dialog = await openPortableLayoutControls(page);
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = text;
      return new Promise(resolve => {
        window.addEventListener('finish-hosted-read', () => { void text.call(this).then(resolve); }, { once: true });
      });
    };
  });
  await dialog.getByLabel('Import layout file').setInputFiles(portableFile(70));
  await expect(dialog.getByRole('status')).toContainText('Reading layout file');
  await page.evaluate(() => window.layoutHost?.dispose());
  await expect(page.locator('dialog[data-topology-layout-backup-root]')).toHaveCount(0);
  await page.evaluate(async path => {
    const { mountTopology } = await import(path) as typeof TopologyHost;
    window.layoutHost = mountTopology(document.querySelector('main')!);
  }, '/src/experiments/konva-canvas/topology-host.ts');
  await awaitDirectWires(page, 1);
  dialog = await openPortableLayoutControls(page);
  await page.evaluate(() => { window.dispatchEvent(new Event('finish-hosted-read')); });
  await expect(dialog.getByLabel('Import layout file')).toHaveValue('');
  await expect(dialog.getByRole('region', { name: 'Layout merge preview' })).toBeHidden();
  await closePortableLayoutControls(page);
});

async function seedLegacyPin(page: Page, logicalKey: string, x: number, y: number) {
  await page.evaluate(({ storageKey, logicalKey, x, y }) => {
    const id = 'n-' + [...JSON.stringify(['node', logicalKey])].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, cards: [[id, x, y, true]], camera: { cx: 101, cy: 102, scale: 0.9 } }));
  }, { storageKey: LEGACY_KEY, logicalKey, x, y });
}

async function seedTopology(page: Page, pinned = true) {
  await navigate(page);
  const saved = await page.evaluate(async ({ pathname, owner, old, next, pinned }) => {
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
      positions: new Map(rows.map((row, i) => [row.key, { x: 30 + i * 365, y: 78, pinned }])),
      camera: { cx: 490, cy: 280, scale: 0.85 }
    });
  }, { pathname: TOPOLOGY, owner: OWNER, old: OLD, next: NEW, pinned });
  expect(saved.status).toBe('committed');
}

async function seedPreferencePair(page: Page, short = false) {
  await navigate(page);
  return page.evaluate(async ({ path, owner, target, short }) => {
    const modelPath = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const codecPath = '/src/experiments/konva-canvas/portable-layout-codec.ts';
    const model = await import(modelPath) as typeof Model;
    const { encodePortableLayoutAsync, decodePortableLayout } = await import(codecPath) as typeof PortableCodec;
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const row: Model.RememberedAssignment = { ownerKey: owner, targetKey: target, kind: 'action', alias: 'Power', endpoint: 'Start' };
    const id = model.assignmentKey(row);
    const targetX = short ? 408 : 740;
    const route: Model.RememberedRoutePreference = { ...model.canonicalRouteIdentity(row)!, geometry: {
      version: 1, family: 'corridor', source: { side: 'right', point: { x: 258, y: 200 } }, target: { side: 'left', point: { x: targetX, y: 200 } },
      sourceLead: { x: 282, y: 200 }, targetLead: { x: targetX - 24, y: 200 },
      bends: short ? [] : [{ x: 365, y: 200 }, { x: 365, y: 120 }, { x: 635, y: 120 }, { x: 635, y: 200 }]
    } };
    const cards = new Map([[owner, { x: 40, y: 100, pinned: false }], [target, { x: targetX, y: 100, pinned: false }]]);
    const decoded = decodePortableLayout(await encodePortableLayoutAsync({ cards, routes: new Map([[id, route]]) }));
    if (!decoded.ok) throw new Error('Invalid fixture layout');
    const [fingerprint, hint] = [...decoded.layout.pendingRoutes!][0]!;
    const result = await store.commit(revision!, { positions: cards, cards: new Map([[owner, { key: owner, name: 'Owner', lastSeenAt: Date.now() }],
      [target, { key: target, name: 'New Peer', lastSeenAt: Date.now() }]]), assignments: new Map([[id, row]]),
      routes: new Map([[id, route]]) });
    if (result.status !== 'committed') throw new Error('Could not seed preference');
    return { id, fingerprint, route, hint };
  }, { path: TOPOLOGY, owner: OWNER, target: NEW, short });
}

async function routeDisk(page: Page) {
  return page.evaluate(async path => {
    const { layout } = await window.rememberedFixture.store(path).read();
    return { routes: [...layout?.routes ?? []], pending: [...layout?.pendingRoutes ?? []], positions: [...layout?.cards ?? []], sizes: [...layout?.sizes ?? []] };
  }, TOPOLOGY);
}

async function movePreferencePair(page: Page) {
  const selected = await page.locator('[data-selection-status]').textContent();
  const { x, y } = selected === '2 nodes selected' ? await physicalCardPoint(page, 'Owner') : await selectTwoCards(page, 'Owner', 'New Peer');
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 45, y + 40, { steps: 4 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
}

test('Undo before readback restores position without deleting an unread dormant route', async ({ page, context }) => {

  const seeded = await seedPreferencePair(page);
  const release = await holdInitialIndexedDb(page, false, true);
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await awaitDirectWires(page, 1);
  const before = (await scene(page)).cards.map(({ id, x, y }) => ({ id, x, y }));
  await movePreferencePair(page);
  expect((await scene(page)).cards.map(({ id, x, y }) => ({ id, x, y }))).not.toEqual(before);
  const backup = await exportPageLayout(page, 'Export layout');
  expect(backup.routes).toBeUndefined();
  await page.getByRole('button', { name: 'Undo last move' }).click();
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  expect((await scene(page)).cards.map(({ id, x, y }) => ({ id, x, y }))).toEqual(before);
  const other = await context.newPage(); await navigate(other);
  await release();
  await expect(page.getByText('Layout edits will be saved after the saved layout is checked.', { exact: true })).toBeHidden();
  await expect.poll(async () => page.evaluate(key => sessionStorage.getItem(key), journalKey)).toBeNull();
  expect((await routeDisk(other)).routes).toEqual([[seeded.id, seeded.route]]);
  expect((await exportPageLayout(page, 'Export layout')).routes).toEqual([{ fingerprint: seeded.fingerprint, ...seeded.hint }]);
});

test('offline Arrange preserves a dormant imported hint beside its stored counterpart', async ({ page, context }) => {

  const seeded = await seedPreferencePair(page, true);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=120`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known wires');
  await awaitDirectWires(page, 1);
  const imported = { ...seeded.hint, geometry: { ...seeded.hint.geometry, cornerRadius: 4 } };
  const before = await exportPageLayout(page, 'Export layout');
  await openPortableLayoutControls(page);
  await page.getByLabel('Import layout file').setInputFiles({ name: 'offline-update.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    ...before,
    cards: before.cards.map(card => card.key === NEW ? { ...card, x: 90, y: 110 } : card),
    routes: [{ fingerprint: seeded.fingerprint, ...imported }]
  })) });
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.getByText('Layout merge applied.', { exact: true })).toBeVisible();
  await closePortableLayoutControls(page);
  const reader = await context.newPage(); await navigate(reader);
  expect(await routeDisk(reader)).toMatchObject({ routes: [[seeded.id, seeded.route]], pending: [[seeded.fingerprint, imported]] });
  const initialPositions = (await routeDisk(reader)).positions;
  await page.getByRole('button', { name: 'Arrange by connections' }).click();
  for (const label of ['Crossings', 'Connection span']) {
    await expect(page.locator(`[data-arrange-summary] dt:text-is("${label}") + dd`)).toHaveText(/^\d+ → \d+$/);
  }
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
  const arranged = await routeDisk(reader);
  expect(arranged.positions).not.toEqual(initialPositions);
  expect(arranged.routes).toEqual([[seeded.id, seeded.route]]);
  expect(arranged.pending).toEqual([[seeded.fingerprint, imported]]);
  expect((await exportPageLayout(page, 'Export layout')).routes).toEqual([{ fingerprint: seeded.fingerprint, ...imported }]);
});

for (const recovery of ['reload', 'retry', 'position-only reload'] as const) test(`background quota: ${recovery} recovers positions without creating route hints`, async ({ page, context }) => {

  const reader = await context.newPage(); await navigate(reader);
  const fixture = await wireFixture(page, {}); fixture.unlock();
  await page.addInitScript(() => {
    if (performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload')) return;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (Array.isArray(key) && key[1] === 'layout') throw new DOMException('Layout save quota', 'QuotaExceededError');
      return put.call(this, value, key);
    };
    const deny = IDBObjectStore.prototype.put;
    Reflect.set(window, 'allowSavedLayout', (allowed = true) => { IDBObjectStore.prototype.put = allowed ? put : deny; });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await awaitDirectWires(page, 1);
  const retry = page.getByRole('button', { name: 'Retry saving device map' });
  await expect(retry).toBeVisible();
  expect((await routeDisk(reader)).positions).toEqual([]);
  const journalContents = () => page.evaluate(key => {
    const raw = sessionStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw) as { positions?: Array<[string, { x: number; y: number; pinned: boolean }]>; routes?: unknown[]; sizes?: unknown[] };
  }, journalKey);
  const sizeCount = recovery === 'position-only reload' ? 0 : 1;
  let savedPeerPosition: { x: number; y: number; pinned: boolean } | undefined;
  if (sizeCount) {
    const peer = await physicalCardPoint(page, 'New Peer');
    await page.mouse.click(peer.x, peer.y);
    const details = bindingList(page, 'New Peer');
    await openCardSize(details);
    await details.getByRole('button', { name: 'Compact', exact: true }).click();
    const saveRetry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(saveRetry).toBeVisible();
    expect(await journalContents()).toBeNull();
    expect(await routeDisk(reader)).toMatchObject({ sizes: [], positions: [] });
    await page.evaluate(() => { (Reflect.get(window, 'allowSavedLayout') as (allowed: boolean) => void)(true); });
    await saveRetry.click();
    await expect.poll(() => routeDisk(reader)).toMatchObject({ sizes: [[NEW, expect.objectContaining({ mode: 'compact' })]],
      positions: expect.arrayContaining([[NEW, expect.objectContaining({ pinned: false })]]) });
    savedPeerPosition = new Map((await routeDisk(reader)).positions).get(NEW);
    await expect(saveRetry).toBeHidden();
    await details.getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => { (Reflect.get(window, 'allowSavedLayout') as (allowed: boolean) => void)(false); });
  }
  await awaitDirectWires(page, 1);
  const owner = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(owner.x, owner.y); await page.mouse.down();
  await page.mouse.move(owner.x - 34, owner.y + 14, { steps: 5 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  const movedOwner = (await scene(page)).cards.find(card => card.text[0] === 'Owner')!;
  const movedPosition = { x: movedOwner.x, y: movedOwner.y, pinned: true };
  const protectedEdits = await journalContents();
  expect(protectedEdits?.routes?.length ?? 0).toBe(0);
  // Quota recovery journals operator edits, not discovery-only placements.
  // New Peer is either already saved by Compact or placed again by discovery.
  expect(protectedEdits?.positions).toEqual([[OWNER, movedPosition]]);
  expect(protectedEdits?.sizes?.length ?? 0).toBe(0); // save-first Compact is already durable
  if (recovery === 'retry') {
    await expect(retry).toBeVisible();
    await page.evaluate(() => { (Reflect.get(window, 'allowSavedLayout') as () => void)(); });
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(page.getByText(/Layout not saved/i)).toBeHidden();
  } else {
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  }
  await awaitDirectWires(page, 1);
  const recoveredCards = (await scene(page)).cards;
  expect(recoveredCards.find(card => card.text[0] === 'Owner')).toMatchObject({ x: movedPosition.x, y: movedPosition.y });
  const peer = recoveredCards.find(card => card.text[0] === 'New Peer')!;
  const peerPosition = { x: peer.x, y: peer.y, pinned: false };
  if (sizeCount) expect(peerPosition).toEqual(savedPeerPosition);
  await expect.poll(() => routeDisk(reader)).toMatchObject({ routes: [], sizes: sizeCount ? [[NEW, expect.objectContaining({ mode: 'compact' })]] : [],
    positions: expect.arrayContaining([[OWNER, movedPosition], [NEW, peerPosition]]) });
  const backup = await exportPageLayout(page, 'Export layout');
  expect(backup.routes).toBeUndefined();
  expect(backup.sizes?.length ?? 0).toBe(sizeCount);
  expect(backup.cards).toEqual(expect.arrayContaining([{ key: OWNER, ...movedPosition }, { key: NEW, ...peerPosition }]));
});

async function wireFixture(page: Page, options: { failInventory?: boolean; empty?: boolean; failedOwner?: boolean; mode?: 'retarget' | 'original'; holdOwner?: boolean; reportWiring?: boolean }) {
  let unlock!: () => void;
  const hold = new Promise<void>(resolve => { unlock = resolve; });
  const requests: string[] = [];
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    requests.push(`${method} ${pathname}`);
    if (!options.holdOwner || pathname === '/nodes/Owner/REST/remote') await hold;
    if (pathname === '/REST') {
      await route.fulfill({ status: options.failInventory ? 503 : 200,
        json: { nodes: options.empty || options.failInventory ? {} : options.failedOwner ? { Owner: {}, Stranger: {} } : { Owner: {}, 'New Peer': {} } } });
    } else if (pathname === '/REST/nodeURLs') {
      await route.fulfill({ status: options.failInventory ? 503 : 200, json: [] });
    } else if (pathname === '/nodes/Owner/REST/remote') {
      const original = options.mode === 'original';
      await route.fulfill({ json: original ? { actions: { Power: { node: 'Old Peer', action: 'On' } }, events: { Observe: { node: 'Old Peer', event: 'Ready' } } }
        : { actions: { Power: { node: 'New Peer', action: 'Start' } }, events: {} } });
    } else if (options.reportWiring && pathname === '/nodes/Owner/REST/remoteActions') {
      await route.fulfill({ json: { Power: { name: 'Power', node: 'Old Peer', action: 'On', bindingState: 'Wired', bindingStateSeqNum: 1 } } });
    } else if (options.reportWiring && pathname === '/nodes/Owner/REST/remoteEvents') await route.fulfill({ json: {} });
    else if (pathname === '/nodes/NewPeer/REST/remote') await route.fulfill({ json: { actions: {}, events: {} } });
    else if (pathname === '/nodes/Stranger/REST/remote') await route.fulfill({ status: 503, json: {} });
    else await route.fulfill({ status: 404, json: {} });
  });
  return { requests, unlock };
}

function powerSocketPoint(page: Page) {
  return page.evaluate(() => {
    type Drawable = NativeShape & { getAbsolutePosition(): { x: number; y: number }; getContent(): HTMLElement };
    const stage = (window as unknown as { Konva: { stages: Drawable[] } }).Konva.stages[0]!;
    const card = stage.find('.topology-card').find(card => card.find('Text').some(text => text.text() === 'Owner'))!;
    const socket = card.find('Circle').find(shape => /Power/u.test(String(shape.getAttr('accessibleDescription')))) as Drawable;
    const canvas = stage.getContent().getBoundingClientRect();
    const pixel = socket.getAbsolutePosition();
    return { x: canvas.left + pixel.x - 2, y: canvas.top + pixel.y };
  });
}

function hasTraceInk(page: Page) {
  return page.evaluate(() => {
    type TraceLayer = NativeShape & { getNativeCanvasElement(): HTMLCanvasElement };
    const stage = (window as unknown as { Konva: { stages: NativeShape[] } }).Konva.stages[0]!;
    const canvas = (stage.find('.trace-ink')[0] as TraceLayer).getNativeCanvasElement();
    return new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer).some(pixel => pixel !== 0);
  });
}

test('a cached Power socket press cannot trace its replacement after live retargeting', async ({ page }) => {
  await seedTopology(page);
  const fixture = await wireFixture(page, { mode: 'retarget' });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    const cached = (await scene(page)).wires.find(wire => wire.kind === 'action')!;
    expect(cached.historical).toBe(true);
    const point = await powerSocketPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    fixture.unlock();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    expect((await scene(page)).wires).toEqual([{ ...cached, historical: false }]);
    expect((await scene(page)).cards.find(card => card.text.includes('New Peer'))?.text).toContain('Start');
    await page.mouse.up();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await hasTraceInk(page)).toBe(false);
    const replacement = await powerSocketPoint(page);
    await page.mouse.click(replacement.x, replacement.y);
    await expect.poll(() => hasTraceInk(page)).toBe(true);
  } finally { fixture.unlock(); }
});

async function cachedPowerWirePoint(page: Page) {
  await awaitDirectWires(page, 2);
  const pick = () => page.evaluate(() => {
      type HitStage = NativeShape & { getContent(): HTMLElement; getIntersection(point: { x: number; y: number }): NativeShape | null };
      const stage = (window as unknown as { Konva: { stages: HitStage[] } }).Konva.stages[0]!;
      const rect = stage.getContent().getBoundingClientRect();
      type HitWire = NativeShape & { getSceneFunc(): (ctx: unknown, wire: HitWire) => void };
      const wire = stage.find('.topology-wire').find(shape => shape.getAttr('bindingAlias') === 'Power') as HitWire | undefined;
      if (!wire) return;
      const samples: { x: number; y: number; length: number }[] = [];
      let x = 0, y = 0;
      const noop = () => undefined;
      wire.getSceneFunc().call(wire, {
        save: noop, restore: noop, setLineDash: noop, beginPath: noop, closePath: noop, strokeShape: noop, stroke: noop, fill: noop,
        moveTo(nextX: number, nextY: number) { x = nextX; y = nextY; },
        lineTo(ex: number, ey: number) { samples.push({ x: (x + ex) / 2, y: (y + ey) / 2, length: Math.hypot(ex - x, ey - y) }); x = ex; y = ey; },
        bezierCurveTo(cx: number, cy: number, dx: number, dy: number, ex: number, ey: number) {
          const length = Math.hypot(ex - x, ey - y);
          for (const t of [.5, .25, .75]) {
            const u = 1 - t;
            samples.push({ x: u ** 3 * x + 3 * u * u * t * cx + 3 * u * t * t * dx + t ** 3 * ex,
              y: u ** 3 * y + 3 * u * u * t * cy + 3 * u * t * t * dy + t ** 3 * ey, length });
          }
          x = ex; y = ey;
        }
      }, wire);
      for (const sample of samples.sort((a, b) => b.length - a.length)) {
        const x = stage.x() + sample.x * stage.scaleX(), y = stage.y() + sample.y * stage.scaleX();
        if (stage.getIntersection({ x, y })?.id() === wire.id() && stage.getContent().contains(document.elementFromPoint(rect.left + x, rect.top + y)))
          return { x: rect.left + x, y: rect.top + y };
      }
      return undefined;
  });
  let point: Awaited<ReturnType<typeof pick>>;
  await expect.poll(async () => { point = await pick(); return point; }, { message: 'The cached Power wire is physically pickable' }).toBeDefined();
  return point!;
}

test('connection inspector shows last-known evidence and rejects a cached wire release after retargeting', async ({ page }) => {
  await seedTopology(page);
  const fixture = await wireFixture(page, { mode: 'retarget', holdOwner: true });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    const wire = await cachedPowerWirePoint(page);
    await page.mouse.click(wire.x, wire.y);
    await expectCachedPowerDetails(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect.poll(() => hasTraceInk(page)).toBe(false);

    const owner = await physicalCardPoint(page, 'Owner');
    await page.mouse.click(owner.x, owner.y);
    const panel = bindingList(page, 'Owner');
    await expect(panel.locator('.canvas-binding-node-name')).toHaveText('Owner');
    await expect(panel.locator('[data-binding-id]')).toHaveCount(2);
    await page.mouse.move(wire.x, wire.y);
    await page.mouse.down();
    fixture.unlock();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    await page.mouse.up();
    await expect(panel.locator('.canvas-binding-node-name')).toHaveText('Owner');
    await expect(panel.locator('[data-binding-id]')).toHaveCount(1);
    await expect(bindingDetails(page, 'Owner')).toBeHidden();
    const row = panel.locator('[data-binding-id]');
    await expect(row).not.toContainText('Old Peer');
    await expect(row).toContainText('New Peer');
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    expect(await hasTraceInk(page)).toBe(false);
  } finally { fixture.unlock(); }
});

for (const mode of ['retarget', 'original'] as const) test(`exact remembered trace ${mode === 'retarget' ? 'clears on retarget' : 'survives evidence promotion'}`, async ({ page }) => {
  await seedTopology(page);
  const fixture = await wireFixture(page, { mode, holdOwner: true });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
    const summary = page.locator('[data-fixture-summary]');
    await expect(summary).toContainText('2 last-known wires');
    const wire = await cachedPowerWirePoint(page);
    await page.mouse.click(wire.x, wire.y);
    await expectCachedPowerDetails(page);
    await expect.poll(() => hasTraceInk(page)).toBe(true);
    fixture.unlock();
    await expect(summary).toContainText(`${mode === 'original' ? 2 : 1} live wires · 0 last-known wires`);
    if (mode === 'original') {
      const panel = bindingDetails(page, 'Owner');
      await expect(panel.getByRole('heading', { name: 'Power', exact: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Follow Old Peer', exact: true })).toBeVisible();
      await expect(panel.locator('.canvas-binding-evidence')).toBeHidden();
      await expect.poll(() => hasTraceInk(page)).toBe(true);
    } else {
      await expect(bindingDetails(page, 'Owner')).toBeHidden();
      const list = bindingList(page, 'Owner');
      await expect(list.getByRole('status')).toHaveText('This binding was reassigned.');
      const row = list.locator('[data-binding-id]');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('New Peer');
      await expect(row).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(() => hasTraceInk(page)).toBe(false);
    }
  } finally { fixture.unlock(); }
});

test('Clear device map dismisses its disconnected card inspector', async ({ page }) => {
  await navigate(page);
  await page.evaluate(async pathname => {
    const store = window.rememberedFixture.store(pathname);
    const { revision } = await store.read();
    const key = 'simple:isolated';
    await store.commit(revision!, { cards: new Map([[key, { key, name: 'Isolated', lastSeenAt: 1_700_000_000_000 }]]) });
  }, TOPOLOGY);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 last-known cards');
  const point = await physicalCardPoint(page, 'Isolated');
  await page.mouse.click(point.x, point.y);
  const inspector = bindingList(page, 'Isolated');
  await expect(inspector).toBeVisible();
  await openMoreTools(page);
  await page.getByRole('button', { name: 'Clear device map' }).click();
  await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
  await expect(page.locator('[data-fixture-summary]')).toContainText('0 last-known cards');
  await expect(inspector).toBeHidden();
});

async function savedPresence(page: Page, pathname: string, seed: string[] = []) {
  return page.evaluate(async ({ pathname, seed }) => {
    const module = '/src/experiments/konva-canvas/remembered-presence-store.ts';
    const { openRememberedPresenceStore } = await import(module) as typeof PresenceStore;
    const store = openRememberedPresenceStore(window, pathname);
    if (seed.length) await store.checkpoint(new Map(seed.map(key => [key, { source: 'http', lastConfirmedAt: Date.now() }])), () => true);
    return [...(await store.read()).keys()].sort();
  }, { pathname, seed });
}

for (const outcome of ['without returning from Locals', 'after disposal', 'with presence removal failure']) test(
  `hosted Clear device map ${outcome === 'with presence removal failure' ? 'reports partial cleanup' : 'clears durable presence'} ${outcome}`, async ({ page, context }) => {
  const disposed = outcome === 'after disposal';
  const fail = outcome === 'with presence removal failure';
  const pathname = '/nodes.html';
  await context.route(url => url.origin !== origin, route => route.abort());
  const reader = await context.newPage();
  await navigate(reader);
  expect(await savedPresence(reader, pathname, ['simple:isolated'])).toEqual(['simple:isolated']);
  expect(await savedPresence(reader, TOPOLOGY, ['simple:unrelated'])).toEqual(['simple:unrelated']);
  await navigate(page);
  await page.evaluate(async path => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const key = 'simple:isolated';
    await store.commit(revision!, { cards: new Map([[key, { key, name: 'Isolated', lastSeenAt: 1_700_000_000_000 }]]) });
  }, pathname);
  await page.route('**/REST', route => route.fulfill({ json: { nodes: {} } }));
  await page.route('**/REST/nodeURLs', route => route.fulfill({ json: [] }));
  await page.goto(`${origin}${pathname}#Topology`);
  const host = page.locator('nodel-topology');
  const summary = host.locator('[data-fixture-summary]');
  const selection = host.locator('[data-selection-status]');
  await expect(summary).toContainText('1 last-known cards');
  await expect(host.locator('.canvas-stage canvas').first()).toBeVisible();
  await host.locator('[data-canvas-tool="select"]').click();
  const point = await physicalCardPoint(page, 'Isolated');
  await page.mouse.click(point.x, point.y);
  await expect(selection).toHaveText('1 node selected');
  await openMoreTools(page);
  await page.getByRole('button', { name: 'Clear device map' }).click();
  if (fail) await page.evaluate(() => {
    const begin = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, names, mode, options) {
      if (this.name !== 'nodel.topology-canvas.presence.v1' || mode !== 'readwrite') return begin.call(this, names, mode, options);
      document.body.dataset.presenceFailed = 'true';
      throw new DOMException('Simulated presence failure', 'QuotaExceededError');
    };
  });
  const transaction = await holdLayoutTransaction(page, true);
  await host.locator('dialog[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
  await expect.poll(transaction.finished).toBe('complete');
  expect(await reader.evaluate(async path => (await window.rememberedFixture.store(path).read()).observations?.cards.length ?? 0, pathname)).toBe(0);
  // Change only the hash; do not implicitly close a popover by clicking outside it.
  await page.evaluate(() => { location.hash = 'Locals'; });
  await expect(host).toHaveAttribute('inert', '');
  const toolbar = page.locator('nodel-toolbar [data-nav-page-id="Locals"]');
  await toolbar.focus();
  if (disposed) {
    await host.evaluate(element => element.remove());
    await expect(host).toHaveCount(0);
  }
  if (fail) expect(await page.locator('body').getAttribute('data-presence-failed')).toBeNull();
  await transaction.release();
  if (fail) await expect(page.locator('body')).toHaveAttribute('data-presence-failed', 'true');
  await expect.poll(() => savedPresence(reader, pathname)).toEqual(fail ? ['simple:isolated'] : []);
  expect(await savedPresence(reader, TOPOLOGY)).toEqual(['simple:unrelated']);
  if (disposed) {
    await page.reload();
    expect(await savedPresence(reader, pathname)).toEqual([]);
    return;
  }
  await expect(selection).toHaveText('1 node selected');
  await expect(summary).toContainText('1 last-known cards');
  const warning = host.getByText('Some saved presence history could not be cleared.', { exact: false });
  await expect(warning).toHaveCount(0);
  await expect(toolbar).toBeFocused();
  await page.evaluate(() => { location.hash = 'Topology'; });
  await expect(selection).toHaveText('0 nodes selected');
  await expect(summary).toContainText('0 last-known cards');
  await expect(host.getByText('Device map cleared.', { exact: false })).toBeVisible();
  if (fail) await expect(warning).toBeVisible();
  else await expect(warning).toHaveCount(0);
  await expect(toolbar).toBeFocused();
});

test('hosted View and More close on hash navigation without restoring topology focus', async ({ page }) => {
  await page.route('**/REST', route => route.fulfill({ json: { nodes: { Owner: {} } } }));
  await page.route('**/REST/nodeURLs', route => route.fulfill({ json: [] }));
  await page.route('**/nodes/Owner/REST/remote', route => route.fulfill({ json: {} }));
  await page.goto(`${origin}/nodes.html#Topology`);
  const host = page.locator('nodel-topology');
  await expect(host.locator('.canvas-stage')).toBeVisible();
  for (const selector of ['[data-view-preferences]', '[data-more-tools]']) {
    const trigger = host.locator(selector);
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await host.evaluate(element => {
      element.addEventListener('focusin', () => { element.setAttribute('data-restored-focus', ''); }, { once: true });
      location.hash = 'Locals';
    });
    await expect(host).toHaveAttribute('inert', '');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(host).not.toHaveAttribute('data-restored-focus', '');
    await page.evaluate(() => { location.hash = 'Topology'; });
    await expect(host).not.toHaveAttribute('inert', '');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(host).not.toHaveAttribute('data-restored-focus', '');
    await host.evaluate(element => { element.dispatchEvent(new FocusEvent('focusin')); element.removeAttribute('data-restored-focus'); });
  }
});

test('Clear device map keeps mounted live promotions beyond the eight-card cut', async ({ page }) => {
  await navigate(page);
  const liveNames = Array.from({ length: 10 }, (_, i) => `Current${i}`);
  await page.evaluate(async ({ pathname, names }) => {
    const store = window.rememberedFixture.store(pathname);
    const { revision } = await store.read();
    const cards = names.map(name => ({ key: `simple:${name.toLowerCase()}`, name, lastSeenAt: 1_700_000_000_000 }));
    await store.commit(revision!, {
      cards: new Map(cards.map(row => [row.key, row])),
      positions: new Map(cards.map(({ key }, i) => [key, { x: 45 + i % 4 * 330, y: 65 + Math.floor(i / 4) * 150, pinned: true }]))
    });
  }, { pathname: TOPOLOGY, names: [...liveNames, 'Discarded'] });
  let release!: () => void;
  const discovery = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') {
      await discovery;
      return route.fulfill({ json: { nodes: Object.fromEntries(liveNames.map(name => [name, {}])) } });
    }
    return route.fulfill({ json: pathname === '/REST/nodeURLs' ? [] : {} });
  });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
    const summary = page.locator('[data-fixture-summary]');
    await expect(summary).toContainText('11 last-known cards');
    const before = (await scene(page)).cards;
    expect(before).toHaveLength(11);
    release();
    await expect(summary).toContainText('10 live cards · 1 last-known cards');
    await openMoreTools(page);
    await page.getByRole('button', { name: 'Clear device map' }).click();
    await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
    await expect(summary).toContainText('10 live cards · 0 last-known cards');
    const positions = (rows: typeof before) => rows.map(({ id, x, y }) => ({ id, x, y })).sort((a, b) => a.id.localeCompare(b.id));
    expect(positions((await scene(page)).cards)).toEqual(positions(before.filter(card => !card.text.includes('Discarded'))));
  } finally { release(); }
});

test('a delayed retarget clears the stale socket trace and restores Selected wire visibility', async ({ page }) => {

  await seedTopology(page);
  const fixture = await wireFixture(page, { mode: 'retarget', holdOwner: true });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
    const summary = page.locator('[data-fixture-summary]');
    await expect(summary).toContainText('2 last-known wires');
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.locator('[data-wire-visibility-choice][value="selected"]').check();
    await page.keyboard.press('Escape');
    const owner = await physicalCardPoint(page, 'Owner');
    await page.mouse.click(owner.x, owner.y);
    await bindingList(page, 'Owner').getByRole('button', { name: 'Close' }).click();
    const socket = await page.evaluate(() => {
      type Drawable = NativeShape & { getAbsolutePosition(): { x: number; y: number }; getContent(): HTMLElement };
      const stage = (window as unknown as { Konva: { stages: Drawable[] } }).Konva.stages[0]!;
      const card = stage.find('.topology-card').find(card => card.find('Text').some(label => label.text() === 'Old Peer'))!;
      const socket = card.find('Circle').find(shape => /\bOn\b/u.test(String(shape.getAttr('accessibleDescription')))) as Drawable;
      const rect = stage.getContent().getBoundingClientRect();
      const { x, y } = socket.getAbsolutePosition();
      return { x: rect.left + x, y: rect.top + y };
    });
    await page.mouse.click(socket.x, socket.y);
    await expect.poll(() => hasTraceInk(page)).toBe(true);
    fixture.unlock();
    await expect(summary).toContainText('1 live wires · 0 last-known wires');
    await expect.poll(() => hasTraceInk(page)).toBe(false);
    await expect.poll(() => page.evaluate(() => {
      type Shape = NativeShape & { isListening(): boolean };
      const stage = (window as unknown as { Konva: { stages: Shape[] } }).Konva.stages[0]!;
      return (stage.find('.topology-wire') as Shape[]).filter(wire => wire.isListening()).length;
    })).toBe(1);
  } finally { fixture.unlock(); }
});

for (const drag of [false, true]) test(`unrelated live enrichment preserves ${drag ? 'Pan drag handoff' : 'a physical socket tap'}`, async ({ page }) => {
  await seedTopology(page);
  let allowLate!: () => void;
  const late = new Promise<void>(resolve => { allowLate = resolve; });
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/REST') await route.fulfill({ json: { nodes: { Owner: {}, 'Old Peer': {}, 'New Peer': {}, Stranger: {} } } });
    else if (path === '/REST/nodeURLs') await route.fulfill({ json: [] });
    else if (path === '/nodes/Stranger/REST/remote') { await late; await route.fulfill({ json: { actions: {}, events: {} } }); }
    else if (path === '/nodes/Owner/REST/remote') await route.fulfill({ json: { actions: { Power: { node: 'Old Peer', action: 'On' } }, events: {} } });
    else if (path.endsWith('/REST/remote')) await route.fulfill({ json: { actions: {}, events: {} } });
    else await route.fulfill({ json: {} });
  });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
    await expect.poll(async () => (await scene(page)).wires.some(wire => !wire.historical && wire.kind === 'action')).toBe(true);
    const point = await powerSocketPoint(page);
    const before = (await scene(page)).cards.find(card => card.text.includes('Owner'))!;
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    allowLate();
    await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
    if (drag) await page.mouse.move(point.x + 35, point.y + 17, { steps: 4 });
    await page.mouse.up();
    if (drag) await expect.poll(async () => (await scene(page)).cards.find(card => card.id === before.id)?.x).toBeGreaterThan(before.x);
    else await expect.poll(() => hasTraceInk(page)).toBe(true);
  } finally { allowLate(); }
});

test('keyboard card focus and Escape immediately update selected-only wire hit ownership', async ({ page }) => {

  await seedTopology(page);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.locator('[data-wire-visibility-choice][value="selected"]').check();
  await page.getByRole('button', { name: 'View', exact: true }).press('Escape');
  const listening = () => page.evaluate(() => {
    type Shape = NativeShape & { listening(): boolean };
    const stage = (window as unknown as { Konva: { stages: Shape[] } }).Konva.stages[0]!;
    return (stage.find('.topology-wire') as Shape[]).filter(wire => wire.listening()).length;
  });
  expect(await listening()).toBe(0);
  const surface = page.locator('.canvas-stage');
  await surface.focus();
  await expect.poll(async () => {
    if (await listening()) return true;
    await surface.press('ArrowRight');
    return false;
  }).toBe(true);
  await surface.press('Escape');
  expect(await listening()).toBe(0);
});

test('a traced historical wire promotes from long dashes to current dots and then solid Wired ink', async ({ page }) => {
  await seedTopology(page);
  await page.addInitScript(() => localStorage.setItem(`nodel.topology.background:${location.pathname}`, 'off'));
  const fixture = await wireFixture(page, { mode: 'original', reportWiring: true });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    const wire = (await scene(page)).wires.find(({ kind }) => kind === 'action')!;
    await page.evaluate(id => {
      type TraceLayer = NativeShape & { getNativeCanvasElement(): HTMLCanvasElement };
      const stage = (window as unknown as { Konva: { stages: NativeShape[] } }).Konva.stages[0]!;
      const canvas = (stage.find('.trace-ink')[0] as TraceLayer).getNativeCanvasElement();
      const ctx = canvas.getContext('2d')!;
      const clear = ctx.clearRect.bind(ctx), stroke = ctx.stroke.bind(ctx);
      ctx.clearRect = (...args) => { canvas.dataset.strokes = ''; clear(...args); };
      ctx.stroke = (path?: Path2D) => {
        canvas.dataset.strokes += `${ctx.lineCap}:${ctx.getLineDash().join(',')}:${ctx.lineDashOffset};`;
        if (path) stroke(path);
        else stroke();
      };
      canvas.dataset.tracedWire = id;
    }, wire.id);
    await selectNative(page, '.topology-wire', wire.id);
    const canvas = page.locator('canvas[data-traced-wire]');
    const readStrokes = async () => (await canvas.getAttribute('data-strokes'))?.split(';').filter(Boolean) ?? [];
    const expectPattern = async (cap: string) => {
      await expect.poll(readStrokes).toEqual([expect.stringMatching(`^${cap}:`), expect.stringMatching(`^${cap}:`)]);
      const strokes = await readStrokes();
      expect(strokes[1]).toBe(strokes[0]); // Halo and core share pattern and phase.
      return strokes[0]!.split(':')[1]!.split(',').map(Number);
    };
    const historicalDash = await expectPattern('butt');
    expect(historicalDash).toHaveLength(2);
    expect(await hasTraceInk(page)).toBe(true);
    const positions = (state: Awaited<ReturnType<typeof scene>>) => state.cards.map(({ id, x, y }) => ({ id, x, y }));
    const savedPositions = positions(await scene(page));
    fixture.unlock();
    await expect.poll(async () => (await scene(page)).wires.find(({ id }) => id === wire.id)?.historical).toBe(false);
    const dots = await expectPattern('round');
    expect(dots).toHaveLength(2);
    expect(dots[0]).toBeLessThan(historicalDash[0]!);
    expect(dots[0]).toBeLessThan(dots[1]!);
    expect(await hasTraceInk(page)).toBe(true);
    expect(fixture.requests).not.toContain('GET /nodes/Owner/REST/remoteActions');
    const current = await scene(page);
    expect(positions(current)).toEqual(expect.arrayContaining(savedPositions));
    await page.getByRole('button', { name: 'Recheck binding', exact: true }).click();
    await expect(page.locator('.canvas-binding-wiring-status')).toContainText('Wired');
    await expect.poll(readStrokes).toEqual(expect.arrayContaining(['round::0']));
    expect((await readStrokes()).every(stroke => stroke.split(':')[1] === '')).toBe(true);
    expect(await hasTraceInk(page)).toBe(true);
    expect(await scene(page)).toEqual(current);
    expect(fixture.requests).toContain('GET /nodes/Owner/REST/remoteActions');
  } finally { fixture.unlock(); }
});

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

async function cardFootprint(page: Page, name: string) {
  return page.evaluate(name => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    const card = stage?.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === name));
    if (!card) return null;
    const body = card.find('Rect')[0]!;
    const sockets = card.find('Circle').filter(shape => typeof shape.getAttr('portId') === 'string');
    return { x: card.x(), y: card.y(), height: body.height(), left: sockets.filter(shape => shape.x() === 0).length,
      right: sockets.filter(shape => shape.x() === body.width()).length };
  }, name);
}

for (const scenario of ['partial', 'asymmetric', 'compact', 'pending pin'] as const) {
  test(`P1 ${scenario}: cached sockets reconcile to current bindings without moving retained cards`, async ({ page }, info) => {

    await navigate(page);
    const at = Date.now();
    const initial = await page.evaluate(async ({ path, at, scenario }) => {
      const store = window.rememberedFixture.store(path);
      const { revision } = await store.read();
      const names = ['Hub', 'Source', 'Blocker'];
      const cards = names.map(name => ({ key: `simple:${name.toLowerCase()}`, name, lastSeenAt: at }));
      const outbound = scenario === 'asymmetric' ? 10 : 1;
      const rows: Model.RememberedAssignment[] = Array.from({ length: outbound }, (_, i) => ({
        kind: 'action', ownerKey: 'simple:hub', alias: `Call ${i}`, targetKey: 'simple:source', endpoint: 'Shared'
      }));
      if (scenario === 'asymmetric') rows.push({ kind: 'action', ownerKey: 'simple:source', alias: 'Send 0', targetKey: 'simple:hub', endpoint: 'Receive 0' });
      const positions = [{ x: 0, y: 0, pinned: true }, { x: 390, y: 0, pinned: scenario !== 'compact' },
        { x: 0, y: scenario === 'partial' ? 110 + 26 * 4 + 28 : scenario === 'pending pin' ? 164 : 560, pinned: true }];
      return store.commit(revision!, { cards: new Map(cards.filter(card => scenario !== 'pending pin' || card.name !== 'Blocker').map(card => [card.key, card])),
        assignments: new Map(rows.map(row => [JSON.stringify(['binding', row.ownerKey, row.kind, `simple:${row.alias.toLowerCase().replaceAll(' ', '')}`]), row])),
        positions: new Map(cards.map((card, i) => [card.key, positions[i]!])), camera: { cx: 300, cy: 250, scale: 0.8 } });
    }, { path: TOPOLOGY, at, scenario });
    expect(initial.status).toBe('committed');
    let unlock!: () => void;
    const held = new Promise<void>(resolve => { unlock = resolve; });
    const outbound = Object.fromEntries(Array.from({ length: scenario === 'asymmetric' ? 10 : 8 }, (_, i) =>
      [`Call ${i}`, { node: 'Source', action: 'Shared' }]));
    const inbound = Object.fromEntries(Array.from({ length: scenario === 'asymmetric' ? 10 : 8 }, (_, i) =>
      [`Send ${i}`, { node: 'Hub', action: `Receive ${i}` }]));
    await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
      const { pathname } = new URL(route.request().url());
      await held;
      if (pathname === '/REST') return route.fulfill({ json: { nodes: scenario === 'pending pin' ? { Hub: {}, Source: {} } : { Hub: {}, Source: {}, Blocker: {} } } });
      if (pathname === '/REST/nodeURLs' || pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (pathname === '/nodes/Hub/REST/remote') return route.fulfill({ json: { actions: outbound, events: {} } });
      if (pathname === '/nodes/Source/REST/remote') return route.fulfill({ json: { actions: inbound, events: {} } });
      if (route.request().method() === 'GET' && /^\/nodes\/(Hub|Source)\/REST\/(remoteActions|remote\/schema)$/u.test(pathname)) return route.fulfill({ json: {} });
      if (pathname === '/nodes/Blocker/REST/remote' && scenario !== 'pending pin') return route.fulfill({ json: { actions: {}, events: {} } });
      throw new Error(`Unexpected fixture request ${route.request().method()} ${pathname}`);
    });
    await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
    const details = bindingList(page, 'Hub');
    const openDetails = async () => {
      const p = await physicalCardPoint(page, 'Hub');
      await page.mouse.click(p.x, p.y);
      await expect(details).toBeVisible();
    };
    try {
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      await expect.poll(async () => {
        const hub = await cardFootprint(page, 'Hub');
        return hub && { ...hub, hasAsymmetricWindows: hub.right >= hub.left + 7 };
      }).toMatchObject(scenario === 'asymmetric' ? { x: 0, y: 0, left: 1, hasAsymmetricWindows: true } : { x: 0, y: 0, left: 0, right: 1 });
      const before = (await cardFootprint(page, 'Hub'))!;
      if (scenario === 'compact') {
        await openDetails();
        await openCardSize(details);
        await details.getByRole('button', { name: 'Compact', exact: true }).click();
        await expect(details.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await details.getByRole('button', { name: 'Close' }).click();
      }
      unlock();
      await expect(page.locator('[data-fixture-summary]')).toContainText(`${scenario === 'asymmetric' ? 20 : 16} live wires · 0 last-known wires`);
      const rows = scenario === 'partial' ? 4 : scenario === 'asymmetric' ? before.right : 1;
      await expect.poll(() => cardFootprint(page, 'Hub')).toEqual({ x: 0, y: 0, left: scenario === 'compact' ? 0 : rows,
        right: rows, height: scenario === 'asymmetric' ? before.height : 110 + 26 * rows });
      await expect.poll(async () => (await cardFootprint(page, 'Source'))?.left).toBe(1);
      await page.screenshot({ path: info.outputPath(`${scenario}-settled.png`), animations: 'disabled' });
      if (scenario === 'partial') {
        const p = await physicalCardPoint(page, 'Blocker');
        await page.mouse.move(p.x, p.y); await page.mouse.down();
        await page.mouse.move(p.x - 280, p.y, { steps: 8 });
        expect(await cardFootprint(page, 'Hub')).toMatchObject({ left: 4, right: 4 });
        await page.mouse.up();
        await expect.poll(async () => (await cardFootprint(page, 'Blocker'))?.x).toBeLessThan(-246);
        await expect.poll(() => cardFootprint(page, 'Hub')).toEqual({ x: 0, y: 0, left: 8, right: 8, height: 318 });
        await page.getByRole('button', { name: 'Undo last move' }).click();
        await expect.poll(() => cardFootprint(page, 'Hub')).toMatchObject({ left: 4, right: 4, height: 214 });
        expect(await cardFootprint(page, 'Blocker')).toMatchObject({ x: 0, y: 242 });
      } else if (scenario === 'compact') {
        // A true zero-row side still has an actionable role-specific aggregate.
        const target = await page.evaluate(() => {
          const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
          const card = stage.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === 'Hub'))!;
          const rail = card.find('.overflow-rail-left')[0]!;
          const socket = rail.find('.overflow-role-hit-local')[0]!;
          const content = document.querySelector('.konvajs-content')!.getBoundingClientRect();
          return { x: content.left + stage.x() + (card.x() + socket.x() + socket.width() / 2) * stage.scaleX(),
            y: content.top + stage.y() + (card.y() + rail.y() + socket.y() + socket.height() / 2) * stage.scaleX() };
        });
        await page.mouse.click(target.x, target.y);
        const chooser = page.getByRole('dialog', { name: 'Choose binding Hub', exact: true });
        await expect(chooser).toContainText('Left overflow · 8 bindings · 8 hidden ports');
        const filter = chooser.getByRole('button', { name: 'Filter', exact: true });
        await expect(filter).toHaveAttribute('data-hint', 'Filter: left overflow · below · local');
        await expect(chooser.getByRole('listitem')).toHaveCount(8);
        await page.reload();
        await expect(page.locator('[data-fixture-summary]')).toContainText('16 live wires');
        await expect.poll(() => cardFootprint(page, 'Hub')).toMatchObject({ left: 0, right: 1, height: 136 });
        await page.getByRole('button', { name: 'Arrange by connections' }).click();
        await page.getByRole('dialog', { name: 'Arrange cards?' }).getByRole('button', { name: 'Confirm' }).click();
        await expect.poll(() => cardFootprint(page, 'Hub')).toEqual({ x: 0, y: 0, left: 0, right: 1, height: 136 });
        await openDetails();
        await openCardSize(details);
        await details.getByRole('button', { name: 'Auto', exact: true }).click();
        await expect.poll(() => cardFootprint(page, 'Hub')).toMatchObject({ left: 8, right: 8, height: 318 });
        await expect(details.getByRole('button', { name: 'Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
      } else if (scenario === 'pending pin') {
        expect(await cardFootprint(page, 'Blocker')).toBeNull();
        const layout = await exportPageLayout(page, 'Export layout');
        expect(layout.cards).toEqual(expect.arrayContaining([{ key: 'simple:hub', x: 0, y: 0, pinned: true },
          { key: 'simple:blocker', x: 0, y: 164, pinned: true }]));
        await openDetails();
        await openCardSize(details);
        await details.getByRole('button', { name: 'Fit all ports' }).click();
        await expect(details).toContainText('Growth will retry when there is room below this card.');
        await details.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(details).toBeHidden();
        await openMoreTools(page);
        await page.getByRole('button', { name: 'Clear device map' }).click();
        await page.locator('dialog[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
        await expect.poll(() => cardFootprint(page, 'Hub')).toEqual({ x: 0, y: 0, left: 8, right: 8, height: 318 });
        await openDetails();
        await openCardSize(details);
        await expect(details.getByRole('button', { name: 'Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
      }
    } finally { unlock(); }
  });
}

async function scene(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    return {
      cards: stage?.find('.topology-card').map(card => ({ id: card.id(), x: card.x(), y: card.y(), height: card.find('Rect')[0]?.height(), text: card.find('Text').map(text => text.text()),
        bins: card.find('.remove-saved-card').map(bin => bin.getAttr('accessibleDescription')) })) ?? [],
      wires: stage?.find('.topology-wire').map(wire => ({ id: wire.id(), kind: wire.getAttr('bindingKind'), owner: wire.getAttr('ownerId'),
        historical: wire.getAttr('historical') === true })) ?? [],
      camera: stage && [(stage.width() / 2 - stage.x()) / stage.scaleX(), (stage.height() / 2 - stage.y()) / stage.scaleX(), stage.scaleX()]
    };
  });
}

async function selectNative(page: Page, selector: '.topology-card' | '.topology-wire', id: string) {
  if (selector === '.topology-card') {
    const card = (await scene(page)).cards.find(card => card.id === id);
    if (!card?.text[0]) throw new Error(`Missing card ${id}`);
    const point = await physicalCardPoint(page, card.text[0]);
    await page.mouse.click(point.x, point.y);
    return;
  }
  if (selector === '.topology-wire') {
    const point = await page.evaluate(wireId => {
      const stage = (window as unknown as { Konva: { stages: (NativeShape & { getContent(): HTMLElement })[] } }).Konva.stages[0]!;
      type WireShape = NativeShape & { getSceneFunc(): (context: unknown, shape: WireShape) => void };
      const wire = stage.find('.topology-wire').find(shape => shape.id() === wireId) as WireShape;
      let x = 0, y = 0;
      const samples: { x: number; y: number; length: number }[] = [];
      const context = {
        save() {}, restore() {}, setLineDash() {}, beginPath() {}, closePath() {}, strokeShape() {}, stroke() {}, fill() {},
        moveTo(nextX: number, nextY: number) { x = nextX; y = nextY; },
        lineTo(nextX: number, nextY: number) {
          samples.push({ x: (x + nextX) / 2, y: (y + nextY) / 2, length: Math.hypot(nextX - x, nextY - y) });
          x = nextX; y = nextY;
        },
        bezierCurveTo(cx: number, cy: number, dx: number, dy: number, ex: number, ey: number) {
          samples.push({ x: (x + 3 * (cx + dx) + ex) / 8, y: (y + 3 * (cy + dy) + ey) / 8, length: Math.hypot(ex - x, ey - y) });
          x = ex; y = ey;
        }
      };
      wire.getSceneFunc().call(wire, context, wire);
      const rect = stage.getContent().getBoundingClientRect();
      const sample = samples.sort((a, b) => b.length - a.length).find(point => {
        const left = stage.x() + point.x * stage.scaleX(), top = stage.y() + point.y * stage.scaleX();
        return left > 0 && left < rect.width && top > 0 && top < rect.height;
      });
      if (!sample) throw new Error(`No visible stroke for ${wireId}`);
      return { x: rect.left + stage.x() + sample.x * stage.scaleX(), y: rect.top + stage.y() + sample.y * stage.scaleX() };
    }, id);
    await page.mouse.click(point.x, point.y);
    return;
  }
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
    const wire = await cachedPowerWirePoint(page);
    await page.mouse.click(wire.x, wire.y);
    await expectCachedPowerDetails(page);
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
    // A rolling status sample can follow the owner's first configuration read.
    // Keep checking the exact discovery reads and allow only that separate GET.
    const statusRequest = 'GET /nodes/Owner/REST/remoteActions';
    expect(requests.filter(request => request === statusRequest).length).toBeLessThanOrEqual(1);
    expect(requests.filter(request => request !== statusRequest).sort()).toEqual(['GET /REST', 'GET /nodes/NewPeer/REST/remote',
      'GET /nodes/Owner/REST/remote', 'GET /nodes/Owner/REST/remote/schema', 'POST /REST/nodeURLs'].sort());
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    expect((await scene(page)).cards.find(card => card.text.includes('Owner'))).toMatchObject({ x: owner.x, y: owner.y });
    const savedAfterReload = await exportPageLayout(page, 'Export layout');
    expect(savedAfterReload.cards.find(card => card.key === OWNER)).toEqual({ key: OWNER, x: owner.x, y: owner.y, pinned: true });
    await selectNative(page, '.topology-card', old.id);
    const details = bindingList(page, 'Old Peer');
    await openNodeMenu(details);
    await expect(details.getByText(/Not found in this scan/u)).toBeVisible();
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

test('a native Pan drag moves the camera without revising direct wire geometry', async ({ page }) => {

  await seedTopology(page);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local`);
  await awaitDirectWires(page, 2);
  const surface = page.locator('.canvas-stage'), box = (await surface.boundingBox())!;
  const revision = async () => (JSON.parse((await surface.getAttribute('data-route-status'))!) as { revision: number }).revision;
  const beforeRevision = await revision();
  const before = (await scene(page)).camera;
  const x = box.x + 65, y = box.y + box.height - 96;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 75, y - 35, { steps: 5 });
  await expect(surface).toHaveAttribute('data-route-status', /"gesture":true/);
  await page.mouse.up();
  await awaitDirectWires(page, 2);
  await expect(surface).toHaveAttribute('data-route-status', /"gesture":false/);
  expect((await scene(page)).camera).not.toEqual(before);
  expect(await revision()).toBe(beforeRevision);
});

test('incomplete discovery keeps history, selected events stay labeled, and clear is local and durable', async ({ page }) => {
  await seedTopology(page);
  await seedLegacyPin(page, OLD, -55, 100);
  const { requests, unlock } = await wireFixture(page, { failInventory: true });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  try {
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    unlock();
    await expect(page.locator('[data-discovery-toggle]')).toHaveAttribute('aria-label', /Inventory unavailable/u);
    const current = await scene(page);
    expect(current.cards.every(card => card.bins.length === 0 && card.text.includes('Unconfirmed / last seen'))).toBe(true);
    await selectNative(page, '.topology-wire', current.wires.find(wire => wire.kind === 'event')!.id);
    const details = bindingDetails(page, 'Owner');
    await expect(details.getByRole('heading', { name: 'Observe', exact: true })).toBeVisible();
    await expect(details.getByText('Last-known, unconfirmed', { exact: true })).toBeVisible();
    await openMoreTools(page);
    await page.getByRole('button', { name: 'Clear device map' }).click();
    const confirmation = page.locator('[data-remembered-confirmation]');
    await expect(confirmation).toContainText('Export the layout first');
    await confirmation.getByRole('button', { name: 'Cancel' }).press('Enter');
    expect((await scene(page)).cards).toHaveLength(3);
    await openMoreTools(page);
    await page.getByRole('button', { name: 'Clear device map' }).click();
    await confirmation.getByRole('button', { name: 'Clear device map' }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Device map cleared.' })).toBeVisible();
    expect((await scene(page)).cards).toHaveLength(0);
    expect([...requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off`);
    expect(await exportPageLayout(page)).toEqual({ format: 'nodel-topology-layout', version: 2, sourcePage: TOPOLOGY, cards: [] });
  } finally { unlock(); }
});

async function holdInitialIndexedDb(page: Page, failOnRelease = false, extendTimeout = false) {
  await page.addInitScript(({ fail, extendTimeout }) => {
    if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'reload') return;
    const open = IDBFactory.prototype.open;
    document.addEventListener('allow-test-storage', () => { IDBFactory.prototype.open = open; }, { once: true });
    IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number): IDBOpenDBRequest {
      if (extendTimeout) {
        const browser: Window = window;
        const set = browser.setTimeout;
        // The adapter arms its open deadline immediately after opening. Extend
        // just this deadline so CI speed cannot turn a stale review into a timeout.
        browser.setTimeout = (handler: TimerHandler, timeout?: number, ...args: unknown[]) => set.call(browser, handler, timeout === 1500 ? 20_000 : timeout, ...args);
        queueMicrotask(() => { browser.setTimeout = set; });
      }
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
  }, { fail: failOnRelease, extendTimeout });
  return () => page.evaluate(() => document.dispatchEvent(new Event('allow-test-storage')));
}

for (const confirmBeforeRead of [false, true]) test(`Arrange rejects a preflight when delayed IDB adds a reservation (confirm before read: ${confirmBeforeRead})`, async ({ page }) => {
  const readable = process.env.VITE_KONVA_READABLE !== '0';
  test.skip(confirmBeforeRead && !readable, 'Save-first confirmation is gated');
  await navigate(page);
  const pin = { key: 'simple:pendingpin', x: 300, y: 120, pinned: true };
  const saved = await page.evaluate(async ({ path, pin }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, { positions: new Map([[pin.key, { x: pin.x, y: pin.y, pinned: pin.pinned }]]) })).status;
  }, { path: TOPOLOGY, pin });
  expect(saved).toBe('committed');
  (await wireFixture(page, {})).unlock();
  const release = await holdInitialIndexedDb(page, false, true);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await awaitDirectWires(page, 1);
  const loading = page.getByText('Layout edits will be saved after the saved layout is checked.');
  await expect(loading).toBeVisible();
  // Move an endpoint out of the initial layout, ensuring Arrange has
  // something to change even though the live graph has already settled.
  await page.getByRole('button', { name: 'Pan tool' }).click();
  const owner = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(owner.x, owner.y); await page.mouse.down();
  await page.mouse.move(owner.x, owner.y + 180, { steps: 5 }); await page.mouse.up();
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 1 node · Undo');
  const positions = async () => (await scene(page)).cards.map(({ id, x, y }) => ({ id, x, y }));
  const before = await positions();
  expect(before).toHaveLength(2);
  const arrange = page.getByRole('button', { name: 'Arrange by connections' });
  const modal = page.locator('[data-topology-arrange-dialog]');
  await arrange.click();
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Confirm' })).toBeEnabled();
  if (confirmBeforeRead) {
    await expect(loading).toBeVisible();
    await modal.getByRole('button', { name: 'Confirm' }).click();
  }
  await release();
  await expect(loading).toBeHidden();
  expect(await positions()).toEqual(before); // No mounted geometry changed during the read.
  if (!confirmBeforeRead) await modal.getByRole('button', { name: 'Confirm' }).click();
  if (readable) {
    await expect(modal.locator('[data-topology-arrange-status]')).toContainText('The layout changed');
    await expect(modal.getByRole('button', { name: 'Retry' })).toBeHidden();
    await expect(modal.getByRole('button', { name: 'Apply without saving' })).toBeHidden();
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await expect(modal).toBeHidden();
  expect(await positions()).toEqual(before);
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  expect((await exportPageLayout(page, 'Export layout')).cards).toContainEqual(pin);
  await arrange.click();
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(positions).not.toEqual(before);
  if (readable) await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
  else await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
});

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
  for (const { id, x, y } of before.cards) expect(after.cards.find(row => row.id === id)).toMatchObject({ x, y });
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

test('large unwired live-first batches the mount and honors late layout for unmounted cards', async ({ page }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/REST') {
      const names = Array.from({ length: 450 }, (_, i) => `Owner${String(i + 1).padStart(3, '0')}`);
      return route.fulfill({ json: { nodes: Object.fromEntries(names.map(name => [name, { name }])) } });
    }
    if (/^\/REST\/nodeURLs(?:ForNode)?$/.test(url.pathname)) return route.fulfill({ json: [] });
    if (/^\/nodes\/Owner\d{3}\/REST\/remote$/.test(url.pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
    if (/\/REST(?:\/|$)/.test(url.pathname)) return route.fulfill({ json: {} });
    return route.continue();
  });
  await navigate(page);
  const late = { x: 4000, y: 5000, pinned: true };
  const early = { x: 3500, y: 5000, pinned: true };
  const savedCamera = { cx: 3900, cy: 4800, scale: 1 };
  expect(await page.evaluate(async ({ path, early, late, savedCamera }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, {
      positions: new Map([['simple:owner001', early], ['simple:owner450', late]]), camera: savedCamera
    })).status;
  }, { path: TOPOLOGY, early, late, savedCamera })).toBe('committed');
  const release = await holdInitialIndexedDb(page, false, true);
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0&refresh=off`);
    await expect(page.locator('[data-topology-scrim]')).toBeHidden();
    const waiting = page.getByText('Layout edits will be saved after the saved layout is checked.');
    await expect(waiting).toBeVisible();
    expect(await page.evaluate(() => {
      const first = performance.getEntriesByName('topology:initial-membership')[0] as PerformanceMark | undefined;
      return first?.detail as unknown;
    })).toMatchObject({ cards: 16, wires: 0, unconnected: expect.arrayContaining(['Owner001']) });
    const before = await scene(page);
    const first = before.cards.find(card => card.text[0] === 'Owner001');
    expect(first).toBeDefined();
    expect(first?.x).not.toBe(early.x);
    expect(before.cards.some(card => card.text[0] === 'Owner450')).toBe(false);
    await release();
    await expect(waiting).toBeHidden();
    await expect.poll(async () => (await scene(page)).cards.find(card => card.text[0] === 'Owner450')).toMatchObject({ x: late.x, y: late.y });
    const after = await scene(page);
    expect(after.cards.find(card => card.id === first!.id)).toMatchObject({ x: first!.x, y: first!.y });
    expect(after.camera).toEqual(before.camera);
    expect(after.wires).toHaveLength(0);
    await expect.poll(async () => (await scene(page)).cards.length).toBe(450);
  } finally { await release(); }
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
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  await page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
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
  for (const { id, x, y } of edited.cards) expect(after.cards.find(row => row.id === id)).toMatchObject({ x, y });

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
      return route.fulfill({ json: { actions: { Power: { node: 'Target', action: 'Go' } }, events: {} } });
    }
    if (pathname === '/nodes/Delayed/REST/remote') {
      await discoveryHold;
      const actions = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`Alias${i}`, { node: 'Reserved', action: `Port${i}` }]));
      return route.fulfill({ json: { actions, events: {} } });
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
      const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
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

test('remembered v2 Auto and Compact survive reload and ignore conflicting legacy localStorage', async ({ page }) => {

  await navigate(page);
  const legacyKey = `nodel.konva.footprints.v1:${encodeURIComponent(TOPOLOGY)}`;
  expect(await page.evaluate(async ({ path, legacyKey }) => {
    const module = '/src/experiments/konva-canvas/footprint-preferences.ts';
    const { footprintPreferenceId } = await import(module) as typeof FootprintPreferences;
    const owner = 'simple:owner', peer = 'simple:target';
    localStorage.setItem(legacyKey, JSON.stringify({ version: 1, entries: {
      [footprintPreferenceId(owner)]: { left: 0, right: 1 }, [footprintPreferenceId(peer)]: 'expand'
    } }));
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const rows = Array.from({ length: 8 }, (_, i) => ({ ownerKey: owner, targetKey: peer, kind: 'action' as const, alias: `Alias${i}`, endpoint: `Port${i}` }));
    return (await store.commit(revision!, {
      cards: new Map([[owner, { key: owner, name: 'Owner', lastSeenAt: 1 }], [peer, { key: peer, name: 'Target', lastSeenAt: 1 }]]),
      assignments: new Map(rows.map(row => [JSON.stringify(['binding', owner, 'action', `simple:${row.alias.toLowerCase()}`]), row])),
      positions: new Map([[owner, { x: 0, y: 0, pinned: true }], [peer, { x: 480, y: 0, pinned: true }]]),
      sizes: new Map<string, Model.RememberedSize>([[owner, { mode: 'auto' }], [peer, { mode: 'compact', compactRows: { left: 2, right: 0 } }]]),
      camera: { cx: 350, cy: 220, scale: 0.85 }
    })).status;
  }, { path: TOPOLOGY, legacyKey })).toBe('committed');
  const legacy = await page.evaluate(key => localStorage.getItem(key), legacyKey);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  for (let load = 0; load < 2; load++) {
    if (load) await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('8 last-known wires');
    await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ right: 8 });
    await expect.poll(() => cardFootprint(page, 'Target')).toMatchObject({ left: 2, height: 162 });
    await install(page);
    expect(await page.evaluate(async ({ path, legacyKey }) => {
      const { layout } = await window.rememberedFixture.store(path).read();
      return { size: [...layout?.sizes ?? []], legacy: localStorage.getItem(legacyKey) };
    }, { path: TOPOLOGY, legacyKey })).toEqual({ size: [['simple:owner', { mode: 'auto' }],
      ['simple:target', { mode: 'compact', compactRows: { left: 2, right: 0 } }]], legacy });
  }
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
  const chooser = bindingList(page, 'Owner');
  await expect(chooser).toBeVisible();
  await chooser.getByRole('button', { name: 'Close' }).click();
  await page.locator('.canvas-stage').focus();
  await page.locator('.canvas-stage').press('p');
  await expect(chooser).toBeVisible();
  await openCardSize(chooser);
  await chooser.getByRole('button', { name: 'Fit all ports' }).click();
  await expect(chooser).toContainText(process.env.VITE_KONVA_READABLE !== '0' ? 'Growth will retry when there is room below this card.' : 'Not enough room to expand');
  expect((await cardFootprint(page, 'Owner'))?.height).toBeLessThanOrEqual(420);
});

test('conflicting owner routes authorize no reads and leave saved assignments intact', async ({ page }) => {
  await seedTopology(page);
  const requests: string[] = [];
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, route => {
    const { pathname } = new URL(route.request().url());
    requests.push(`${route.request().method()} ${pathname}`);
    if (pathname === '/REST') return route.fulfill({ json: { nodes: {} } });
    if (pathname === '/REST/nodeURLs') return route.fulfill({ json: [
      { node: 'Owner', address: `${origin}/nodes/Owner/` },
      { node: 'Owner', name: 'Rejected Identity', address: `${origin}/nodes/RejectedIdentity/` },
      { node: 'New Peer', address: `${origin}/nodes/NewPeer/` }
    ] });
    if (/^\/nodes\/(?:Owner|RejectedIdentity)\/REST\/remote$/u.test(pathname)) return route.fulfill({ json: {
      actions: { Power: { node: 'New Peer', action: 'Start' } }, events: {}
    } });
    if (pathname === '/nodes/NewPeer/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&health=off`);
  const summary = page.locator('[data-fixture-summary]');
  await expect(summary).toContainText('scheduler settled');
  await expect(summary).toContainText('0 live wires · 2 last-known wires');
  await expect.poll(async () => (await scene(page)).wires.map(({ kind, historical }) => [kind, historical])).toEqual(expect.arrayContaining([
    ['action', true], ['event', true]
  ]));
  expect(requests).toContain('GET /nodes/NewPeer/REST/remote');
  expect(requests.filter(request => /^GET \/nodes\/(?:Owner|RejectedIdentity)\//u.test(request))).toEqual([]);
  await install(page);
  const assignments = await page.evaluate(async path => (await window.rememberedFixture.store(path).read()).observations?.assignments, TOPOLOGY);
  expect(assignments).toHaveLength(2);
  expect(assignments).toEqual(expect.arrayContaining([
    { ownerKey: OWNER, targetKey: OLD, kind: 'action', alias: 'Power', endpoint: 'On' },
    { ownerKey: OWNER, targetKey: OLD, kind: 'event', alias: 'Observe', endpoint: 'Ready' }
  ]));
});

test('accepted alternate route with partial assignments retains current assignments without erasing omitted history', async ({ page, context }) => {
  await seedTopology(page);
  const alternate = origin.replace('127.0.0.1', 'localhost');
  const setup = async (tab: Page) => {
    const ownerReads: string[] = [];
    await tab.route(/\/(?:REST(?:\/|$)|nodes\/)/u, route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/REST') return route.fulfill({ json: { nodes: {} } });
      if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [
        // One validated route on another origin. Multiple candidates require
        // complete configuration before a route can be selected.
        { node: 'Owner', address: `${alternate}/nodes/Owner/` },
        { node: 'New Peer', address: `${origin}/nodes/NewPeer/` }
      ] });
      if (url.pathname === '/nodes/Owner/REST/remote') {
        ownerReads.push(`${route.request().method()} ${url.href}`);
        if (url.origin === alternate) return route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin }, json: {
          actions: { Power: { node: 'New Peer', action: 'Start' } },
          // An invalid node name provides partial evidence. Observe
          // is absent, not an explicit unset or a verified deletion.
          events: { Incomplete: { node: '---', event: 'Idle' } }
        } });
      }
      if (url.pathname === '/nodes/NewPeer/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
      return route.fulfill({ status: 404, json: {} });
    });
    return ownerReads;
  };
  const baseline = await context.newPage();
  const expectedRead = `GET ${alternate}/nodes/Owner/REST/remote`;
  try {
    const reads = await setup(baseline);
    await baseline.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&health=off`);
    await expect.poll(async () => (await scene(baseline)).wires.map(({ kind, historical }) => [kind, historical])).toEqual([['action', false]]);
    expect(reads).toEqual([expectedRead]);
  } finally { await baseline.close(); }
  const reads = await setup(page);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&health=off`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await expect.poll(async () => (await scene(page)).wires.sort((a, b) => Number(a.historical) - Number(b.historical))
    .map(({ kind, historical }) => [kind, historical])).toEqual([['action', false], ['event', true]]);
  expect(reads).toEqual([expectedRead]);
  // The partial read preserves the historical event without protecting an
  // otherwise absent card. Both currently observed endpoints stay protected.
  await expect.poll(async () => (await scene(page)).cards.filter(card => card.bins.length).map(card => card.bins))
    .toEqual([['Remove Old Peer from saved map']]);
  expect((await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.text).toContain('Unconfirmed / last seen');
  await install(page);
  await expect.poll(() => page.evaluate(async path => {
    const { observations } = await window.rememberedFixture.store(path).read();
    return observations && [...observations.assignments].sort((a, b) => a.kind.localeCompare(b.kind));
  }, TOPOLOGY)).toEqual([
    { ownerKey: OWNER, targetKey: NEW, kind: 'action', alias: 'Power', endpoint: 'Start' },
    { ownerKey: OWNER, targetKey: OLD, kind: 'event', alias: 'Observe', endpoint: 'Ready' }
  ]);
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

const journalKey = `nodel.topology-canvas.pending-edits.v2:${TOPOLOGY}`;

async function dropSavedOwner(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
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
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const card = stage.find('.topology-card').find(shape => shape.find('Text').some(label => label.text() === name))!;
    const body = card.find('Rect')[0]!;
    return { x: x + stage.x() + (card.x() + body.width() / 2) * stage.scaleX(),
      y: y + stage.y() + (card.y() + body.height() / 2) * stage.scaleX() };
  }, { name, x, y });
}

for (const tool of ['Pan', 'Select'] as const) for (const finish of ['release', 'Escape'] as const) {
  test(`${tool}: ${finish === 'Escape' ? 'Escape from a moved preview' : 'release after returning to the exact origin'} restores direct geometry and allows a style swap`, async ({ page }) => {

    await navigate(page);
    const saved = await page.evaluate(async path => {
      const store = window.rememberedFixture.store(path);
      const { revision } = await store.read();
      const cards = ['Source', 'Blocker', 'Target'].map(name => ({ name, key: `simple:${name.toLowerCase()}`, lastSeenAt: Date.now() }));
      const [source, , target] = cards;
      const edge: Model.RememberedAssignment = { ownerKey: source!.key, targetKey: target!.key, kind: 'action', alias: 'Call', endpoint: 'Respond' };
      return (await store.commit(revision!, {
        cards: new Map(cards.map(card => [card.key, card])),
        assignments: new Map([[JSON.stringify(['binding', edge.ownerKey, edge.kind, 'simple:call']), edge]]),
        positions: new Map(cards.map((card, index) => [card.key, { x: 40 + index * 340, y: 135, pinned: true }])),
        camera: { cx: 485, cy: 230, scale: 1 }
      })).status;
    }, TOPOLOGY);
    expect(saved).toBe('committed');
    (await wireFixture(page, { failInventory: true })).unlock();
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
    await awaitDirectWires(page, 1);
    const path = () => page.evaluate(() => {
      const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
      type HitContext = { bezierCurveTo(...points: number[]): void } & Record<string, (...points: number[]) => void>;
      const wire = stage.find('.topology-wire')[0] as NativeShape & { hitFunc(): (ctx: HitContext, shape: NativeShape) => void };
      const curves: number[][] = [];
      const noop = () => {};
      wire.hitFunc().call(wire, {
        beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, strokeShape: noop, fillShape: noop,
        bezierCurveTo: (...points: number[]) => { curves.push(points); }
      }, wire);
      return curves;
    });
    const before = await path(), cards = (await scene(page)).cards;
    await page.getByRole('button', { name: `${tool} tool` }).click();
    const start = await physicalCardPoint(page, 'Source');
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x + 22, start.y + 35, { steps: 4 });
    await expect.poll(async () => (await scene(page)).cards).not.toEqual(cards);
    await expect.poll(path).not.toEqual(before);
    if (finish !== 'Escape') {
      await page.mouse.move(start.x, start.y, { steps: 4 });
      await expect.poll(async () => (await scene(page)).cards).toEqual(cards);
      expect(await path(), 'returning to the origin restores the published geometry even before release').toEqual(before);
    }
    if (finish === 'Escape') await page.keyboard.press('Escape');
    await page.mouse.up();
    await awaitDirectWires(page, 1);
    expect((await scene(page)).cards).toEqual(cards);
    expect(await path()).toEqual(before);
    await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByRole('button', { name: 'More styles' }).click();
    await page.locator('[data-direct-style][value="soft"]').check();
    await awaitDirectWires(page, 1);
    expect(await path()).not.toEqual(before);
  });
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

test('physical group drop saves one journal and IDB transaction and updates affected direct wires at non-unit zoom', async ({ page, context }) => {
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
  await awaitDirectWires(page, 2);
  const initialPaths = await rememberedHitPaths(page);
  const scale = before.camera![2]!;
  expect(scale).not.toBe(1);
  const writes = () => page.evaluate(() => ({ journal: Reflect.get(window, 'groupJournalWrites') as string[], tx: window.rollbackIdbAudit.filter(row => row === 'tx:readwrite').length }));
  const settled = await writes();

  for (const finish of ['zero', 'escape', 'hidden', 'freeze'] as const) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 40, { steps: 5 });
    await expect.poll(() => rememberedHitPaths(page)).not.toEqual(initialPaths);
    expect(await writes()).toEqual(settled);
    if (finish === 'escape') await page.keyboard.press('Escape');
    else if (finish === 'zero') await page.mouse.move(x, y);
    else if (finish === 'freeze') {
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      await page.mouse.move(x + 110, y + 70);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    } else await page.evaluate(() => {
      const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
      const member = stage.find('.topology-card').find(card => card.find('Text').some(label => label.text() === 'Old Peer'))!;
      (member as NativeShape & { hide(): void; show(): void }).hide();
      (member as NativeShape & { hide(): void; show(): void }).show();
    });
    await page.mouse.up();
    expect((await scene(page)).cards).toEqual(before.cards);
    expect(await writes()).toEqual(settled);
    await expect.poll(() => rememberedHitPaths(page)).toEqual(initialPaths);
  }
  const reader = await context.newPage();
  await navigate(reader);
  const read = () => reader.evaluate(async ({ path, owner, old, next }) => {
    const recorded = await window.rememberedFixture.store(path).read();
    return { revision: recorded.revision, owner: recorded.layout?.cards.get(owner), old: recorded.layout?.cards.get(old), next: recorded.layout?.cards.get(next),
      routes: [...(recorded.layout?.routes ?? [])] };
  }, { path: TOPOLOGY, owner: OWNER, old: OLD, next: NEW });
  const baseline = await read();
  expect([baseline.owner?.pinned, baseline.old?.pinned]).toEqual([true, false]);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 54, y - 28, { steps: 5 });
  await expect.poll(() => rememberedHitPaths(page)).not.toEqual(initialPaths);
  expect(await writes()).toEqual(settled);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-topology-arrange]')!.click());
  await expect(page.locator('[data-topology-arrange-dialog]')).toBeHidden();
  // Preserve pointer capture: a second trusted mouse click ends the drag.
  await page.locator('[data-more-tools]').evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator('[data-more-popover]')).toBeVisible();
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
  await expect.poll(async () => (await writes()).journal.length).toBe(settled.journal.length + 1);
  const journal = (await writes()).journal.slice(settled.journal.length);
  expect(journal).toHaveLength(1);
  const batch = JSON.parse(journal[0]!) as { positions: [string, { pinned: boolean }][]; routes?: [string, Model.RememberedRoutePreference][] };
  expect([...batch.positions].sort()).toEqual([[OLD, expect.objectContaining({ pinned: true })], [OWNER, expect.objectContaining({ pinned: true })]]);
  expect(batch.routes?.length ?? 0).toBe(0);
  const settledPaths = await rememberedHitPaths(page);
  expect(settledPaths).not.toEqual(initialPaths);
  await expect.poll(async () => (await read()).revision).toBe(baseline.revision! + 1);
  const durable = await read();
  expect(durable.routes).toEqual(baseline.routes);
  expect(durable.next).toEqual(baseline.next);
  for (const [name, position] of [['Owner', durable.owner], ['Old Peer', durable.old]] as const) {
    const card = moved.cards.find(row => row.text.includes(name))!;
    expect(position).toEqual({ x: card.x, y: card.y, pinned: true });
  }
  expect((await writes()).tx - settled.tx).toBe(1);
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  await awaitDirectWires(page, 2);
  await expect.poll(() => rememberedHitPaths(page)).toEqual(settledPaths);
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
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (Array.isArray(key) && key[1] === 'layout' && (key[2] === 'simple:owner' || key[2] === 'simple:oldpeer')) {
        throw new DOMException('Group move quota', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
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
    const undo = page.getByRole('button', { name: 'Undo last move' });
    if (finish === 'commit') {
      const dropped = (await scene(page)).cards.find(card => card.text.includes('Owner'))!;
      await expect.poll(read).toEqual({ x: dropped.x, y: dropped.y, pinned: true });
      await undo.click();
      await expect(undo).toBeDisabled();
    } else {
      await expect(undo).toBeDisabled();
      expect(await read()).toEqual({ x: 30, y: 78, pinned: true });
    }
    await expect.poll(async () => {
      const live = await scene(page);
      return first.cards.map(({ id }) => {
        const card = live.cards.find(row => row.id === id);
        return card && { id, x: card.x, y: card.y };
      });
    }).toEqual(first.cards.map(({ id, x, y }) => ({ id, x, y })));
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
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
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
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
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
    await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
    await expect(method === 'button' ? undo : diagram).toBeFocused();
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

for (const action of ['move', 'arrangement'] as const) for (const method of ['button', 'Control+z', 'Meta+z'] as const) {
  for (const slow of [false, true]) test(`quiet ${action} Undo with ${method} and ${slow ? 'held' : 'prompt'} IDB completion`, async ({ page, context }) => {

    await seedTopology(page, false);
    (await wireFixture(page, { failInventory: true })).unlock();
    await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
    const diagram = page.locator('.canvas-stage');
    const undo = page.getByRole('button', { name: `Undo last ${action}` });
    const arrange = page.getByRole('button', { name: 'Arrange by connections' });
    const saving = page.locator('[data-topology-layout-saving]');
    const before = await scene(page);
    const area = await diagram.boundingBox();
    await auditLayoutInteraction(page);
    if (action === 'arrangement') {
      await arrange.click();
      const dialog = page.getByRole('dialog', { name: 'Arrange cards?' });
      await expect(dialog.locator('[data-arrange-summary]')).toContainText(/Moved/i);
      expect(await scene(page)).toEqual(before);
      expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual(['showModal', 'open attribute changed']);
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    } else {
      const point = await physicalCardPoint(page, 'Owner');
      await page.mouse.move(point.x, point.y); await page.mouse.down();
      await page.mouse.move(point.x + 34, point.y + 29, { steps: 5 }); await page.mouse.up();
    }
    await expect(undo).toBeEnabled();
    const after = await scene(page);
    expect(after.cards).not.toEqual(before.cards);
    const reader = await context.newPage();
    await navigate(reader, 'quiet-undo-observer');
    await expect.poll(() => reader.evaluate(async pathname => {
      const { revision } = await window.rememberedFixture.store(pathname).read();
      return revision;
    }, TOPOLOGY)).toBe(2);
    await reader.close();
    await page.bringToFront();
    const gate = await holdLayoutTransaction(page);
    const activated = method === 'button' ? undo : diagram;
    await activated.focus();
    await page.evaluate(() => { window.layoutDialogAudit.length = 0; window.layoutFocusAudit.length = 0; });
    if (method === 'button') await undo.click();
    else await page.keyboard.press(method);
    try {
      await expect.poll(gate.started).toBe(true);
      expect((await scene(page)).cards).toEqual(after.cards);
      await expect(activated).toBeFocused();
      await expect(undo).toBeDisabled();
      if (slow) {
        await expect(saving).toHaveText('Saving layout…');
        await expect(saving).toHaveAttribute('data-slow', 'true');
        expect(await diagram.boundingBox()).toEqual(area);
        expect(await page.evaluate(() => window.layoutFocusAudit)).toEqual([]);
        // A real second keyboard press, direct button activation and Arrange
        // must not replace, repeat or open over the active Undo.
        await page.keyboard.press(method === 'button' ? 'Enter' : method);
        await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-topology-arrange]')?.click());
        await arrange.focus();
        await page.evaluate(() => { window.layoutFocusAudit.length = 0; });
      }
    } finally { await gate.release(); }
    await expect(page.locator('[data-move-status]')).toHaveText(action === 'move' ? 'Move undone' : 'Arrangement undone');
    await expect(saving).toBeEmpty();
    await expect(slow ? arrange : method === 'button' ? page.locator('[data-canvas-undo]') : diagram).toBeFocused();
    expect(await page.evaluate(() => ({ dialogs: window.layoutDialogAudit, focus: window.layoutFocusAudit }))).toEqual({ dialogs: [], focus: [] });
    expect(await scene(page)).toEqual(before);
    await page.reload();
    await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
    expect((await scene(page)).cards).toEqual(before.cards);
    await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
  });
}

for (const intermediate of ['narrow', 'zero'] as const) test(`quiet Undo ignores a transient ${intermediate} viewport that returns before settlement`, async ({ page }) => {

  await seedTopology(page, false);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const diagram = page.locator('.canvas-stage');
  const canvas = diagram.locator('canvas').first();
  const originalSize = await canvas.boundingBox();
  const drag = async () => {
    const point = await physicalCardPoint(page, 'Owner');
    await page.mouse.move(point.x, point.y); await page.mouse.down();
    await page.mouse.move(point.x + 34, point.y + 29, { steps: 5 }); await page.mouse.up();
  };
  await drag();
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await expect(undo).toBeEnabled();
  const gate = await holdLayoutTransaction(page);
  await undo.click();
  try {
    await expect.poll(gate.started).toBe(true);
    for (const width of [intermediate === 'zero' ? '0px' : '700px', '']) {
      await diagram.evaluate((element, width) => new Promise<void>(resolve => {
        if (!(element instanceof HTMLElement)) throw new Error('Expected drawable stage');
        const observer = new ResizeObserver(() => { observer.disconnect(); requestAnimationFrame(() => resolve()); });
        observer.observe(element);
        if (width === '0px') element.style.borderWidth = '0';
        else element.style.removeProperty('border-width');
        element.style.width = width;
      }), width);
    }
    expect(await canvas.boundingBox()).toEqual(originalSize);
  } finally { await gate.release(); }
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  expect(await canvas.boundingBox()).toEqual(originalSize);
  const restored = (await scene(page)).cards;
  await drag();
  await expect(undo).toBeEnabled();
  expect((await scene(page)).cards).not.toEqual(restored);
});

for (const persisted of [true, false]) test(`quiet Undo reconciles an IDB attempt on ${persisted ? 'freeze and resume' : 'disposal'}`, async ({ page }) => {

  await seedTopology(page, false);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const before = await scene(page);
  const point = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 34, point.y + 29, { steps: 5 }); await page.mouse.up();
  const moved = await scene(page);
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await expect(undo).toBeEnabled();
  // Flush the provisional edit before intercepting the inverse transaction.
  const readRevision = () => page.evaluate(async () => {
    const module = '/src/experiments/konva-canvas/remembered-map-store.ts';
    const model = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const adapter = '/src/experiments/konva-canvas/remembered-map-adapter.ts';
    const { RememberedMapStore } = await import(module) as typeof Store;
    const { rememberedMapScope } = await import(model) as typeof Model;
    const { createIndexedDbRememberedAdapter } = await import(adapter) as typeof Adapter;
    return (await new RememberedMapStore(rememberedMapScope(location.pathname), createIndexedDbRememberedAdapter()).read()).revision;
  });
  await expect.poll(readRevision).toBe(2);
  await auditLayoutInteraction(page);
  const gate = await holdLayoutTransaction(page, persisted);
  await undo.click();
  const saving = page.locator('[data-topology-layout-saving]');
  try {
    await expect.poll(gate.started).toBe(true);
    await expect(saving).toHaveText('Saving layout…');
    await page.evaluate(value => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: value })), persisted);
    await expect(saving).toBeEmpty();
  } finally { await gate.release(); }
  await expect.poll(gate.finished).toBe(persisted ? 'complete' : 'abort');
  if (persisted) {
    expect(await scene(page)).toEqual(moved);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
    expect(await scene(page)).toEqual(before);
  } else expect((await scene(page)).cards).toHaveLength(0);
  expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual([]);
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  expect((await scene(page)).cards).toEqual((persisted ? before : moved).cards);
});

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
  const positions = ({ cards }: Awaited<ReturnType<typeof scene>>) => cards.map(({ id, x, y }) => ({ id, x, y }));
  expect(positions(await scene(page))).toEqual(positions(before));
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
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  const before = await scene(page);
  expect(before.cards.find(card => card.id === owner.id)).toMatchObject({ x: owner.x + 25, y: owner.y + 15 });
  expect(initial.cards.find(card => card.text.includes('New Peer'))).not.toMatchObject({ x: 2000, y: 500 });
  await selectTwoCards(page, 'Owner', 'New Peer');
  await drag('Owner', 45, 25);
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 2 nodes · Undo');
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  expect((await scene(page)).cards).toEqual(before.cards);
  if (newer) {
    await page.getByRole('button', { name: 'Pan tool' }).click();
    await drag('New Peer', -35, 40);
    await expect(page.locator('[data-move-status]')).toHaveText('Moved 2 nodes · Undo');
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

test('rollback Undo preserves the saved snapshot and offers export after session quota failure', async ({ page }) => {
  const readable = process.env.VITE_KONVA_READABLE !== '0';
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 complete');
  const { x, y } = await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 40, y + 25, { steps: 4 }); await page.mouse.up();
  const moved = (await scene(page)).cards;
  const dropped = moved.find(card => card.text.includes('Owner'))!;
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
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await undo.click();
  if (readable) {
    const dialog = page.getByRole('dialog', { name: 'Undo move' });
    await expect(dialog).toContainText('quota');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(undo).toBeEnabled();
  } else {
    await expect(page.locator('[data-session-save-warning]')).toContainText('Export the current layout');
  }
  expect((await scene(page)).cards).toEqual(readable ? moved : before.cards);
  expect(await page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY)).toBe(saved);
  const exported = await exportPageLayout(page, currentView);
  expect(exported.cards).toHaveLength(2);
  expect(exported.cards.every(card => card.pinned === readable)).toBe(true);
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
  await selectTwoCards(page, 'Owner', 'New Peer');
  const before = await scene(page);
  const drag = async () => {
    const point = await physicalCardPoint(page, 'Owner');
    await page.mouse.move(point.x, point.y); await page.mouse.down();
    await page.mouse.move(point.x + 43, point.y + 25, { steps: 4 }); await page.mouse.up();
  };
  await drag();
  const moved = await scene(page);
  const read = () => page.evaluate(key => sessionStorage.getItem(key)!, LEGACY_KEY);
  const rows = async () => (JSON.parse(await read()) as { cards: [string, number, number, boolean][] }).cards;
  const movedRows = moved.cards.map(({ id, x, y }) => [id, x, y, true]);
  await expect.poll(rows).toEqual(expect.arrayContaining(movedRows));
  expect(await rows()).toHaveLength(2_048);
  const previous = await read();
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await undo.click();
  if (process.env.VITE_KONVA_READABLE !== '0') {
    const dialog = page.getByRole('dialog', { name: 'Undo move' });
    await expect(dialog).toContainText('durable limit reached');
    expect((await scene(page)).cards).toEqual(moved.cards);
    expect(await read()).toBe(previous);
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(dialog).toContainText('durable limit reached');
    expect(await read()).toBe(previous);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(undo).toBeEnabled();
    return;
  }
  const warning = page.locator('[data-session-save-warning]');
  await expect(warning).toContainText('Export the current layout');
  expect((await scene(page)).cards).toEqual(before.cards);
  expect(await read()).toBe(previous);

  // A new single-card drop fits on its own, but it must not lose the other
  // member of the failed Undo. Explicit lifecycle flush avoids a timing guess.
  const single = await physicalCardPoint(page, 'Owner');
  await page.mouse.click(single.x, single.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await page.getByRole('button', { name: 'Pan tool' }).click();
  await drag();
  expect((await scene(page)).cards).not.toEqual(before.cards);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(warning).toBeVisible();
  expect(await read()).toBe(previous);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));

  // Repinning both previously outstanding members makes the batch fit again.
  await selectTwoCards(page, 'Owner', 'New Peer');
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
  const nextSingle = await physicalCardPoint(page, 'Owner');
  await page.mouse.click(nextSingle.x, nextSingle.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await page.getByRole('button', { name: 'Pan tool' }).click();
  const latest = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(latest.x, latest.y); await page.mouse.down();
  await page.mouse.move(latest.x + 20, latest.y + 31, { steps: 4 }); await page.mouse.up();
  expect(await read()).toBe(checkpoint);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(warning).toBeVisible();
  expect(await read()).toBe(checkpoint);
});

test('remembered Undo reports quota and preserves the saved layout according to feature mode', async ({ page, context }) => {
  const readable = process.env.VITE_KONVA_READABLE !== '0';
  await seedSixForUndo(page);
  const { before, after } = await placeUndoGroup(page);
  const reader = await context.newPage(); await navigate(reader);
  const read = () => reader.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, alpha: layout?.cards.get('simple:alpha') };
  }, TOPOLOGY);
  await expect.poll(async () => (await read()).alpha?.x).toBe(after.cards.find(card => card.text.includes('Alpha'))!.x);
  const disk = await read();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === 'layout') throw new DOMException('Test quota', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  await page.bringToFront();
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await undo.click();
  if (readable) {
    const dialog = page.getByRole('dialog', { name: 'Undo move' });
    await expect(dialog).toContainText('quota');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(undo).toBeEnabled();
  } else {
    await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
    await expect(page.locator('.canvas-saved-map-controls [role="status"]')).toContainText('quota');
  }
  expect((await scene(page)).cards).toEqual(readable ? after.cards : before.cards);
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
  await openMoreTools(page);
  await page.getByRole('button', { name: 'Clear device map' }).click();
  const dialog = page.locator('[data-remembered-confirmation]');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Meta+z');
  expect(await shortcut({})).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await openMoreTools(page);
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

  const repeatOrigin = await physicalCardPoint(page, 'Alpha');
  await page.mouse.move(repeatOrigin.x, repeatOrigin.y); await page.mouse.down();
  await page.mouse.move(repeatOrigin.x + 22, repeatOrigin.y + 32, { steps: 3 }); await page.mouse.up();
  const secondDrop = (await scene(page)).cards;
  expect(secondDrop.filter(card => {
    const before = oldDrop.find(row => row.id === card.id)!;
    return before.x !== card.x || before.y !== card.y;
  })).toHaveLength(5);
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 5 nodes · Undo');
  await undo.focus(); await page.keyboard.press('Enter');
  // Quiet Undo must not steal focus back from the activated Undo control.
  await expect(undo).toBeFocused();
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  expect((await scene(page)).cards).toEqual(oldDrop);
  expect(await shortcut({})).toBe(true);
  await expect(undo).toBeDisabled();
});

test('Undo rejects a mismatched member atomically and is invalidated by a real external layout conflict', async ({ page, context }) => {
  await seedSixForUndo(page);
  await placeUndoGroup(page);
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const bravo = stage.find('.topology-card').find(card => card.find('Text').some(text => text.text() === 'Bravo'))!;
    (bravo as NativeShape & { x(value: number): void }).x(bravo.x() + 10);
  });
  const mismatched = (await scene(page)).cards;
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-move-status]')).toHaveText('Cannot undo move: the affected cards changed.');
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
      await openPortableLayoutControls(page);
      await page.getByLabel('Import layout file').setInputFiles({ name: 'undo.json', mimeType: 'application/json', buffer: Buffer.from(full) });
      await page.getByRole('button', { name: 'Apply merge' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Layout merge applied' })).toBeVisible();
      await closePortableLayoutControls(page);
    } else if (mutation === 'clear') {
      await openMoreTools(page);
      await page.getByRole('button', { name: 'Clear device map' }).click();
      await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Clear device map' }).click();
    } else {
      // Forgetting an unrelated card does not consume the recorded group.
      for (const name of ['Foxtrot', 'Alpha']) {
        await expect.poll(async () => (await scene(page)).cards.find(row => row.text.includes(name))?.bins).toEqual([`Remove ${name} from saved map`]);
        const body = await physicalCardPoint(page, name);
        await page.mouse.click(body.x, body.y);
        const list = bindingList(page, name);
        await openNodeMenu(list);
        await list.getByRole('button', { name: 'Remove from saved map' }).click();
        await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Remove from saved map' }).click();
        await expect.poll(async () => (await scene(page)).cards.some(card => card.text.includes(name))).toBe(false);
        if (name === 'Foxtrot') await expect(undo).toBeEnabled();
      }
    }
    if (mutation === 'arrange' && process.env.VITE_KONVA_READABLE !== '0') {
      await expect(undo).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
    } else await expect(undo).toBeDisabled();
  });
}

test('settled drop survives immediate real-entry reload before the debounced transaction', async ({ page }) => {
  await seedTopology(page);
  const network = await wireFixture(page, { failInventory: true });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const moved = await dropSavedOwner(page);
  const checkpoint = await page.waitForFunction(key => sessionStorage.getItem(key)?.includes('simple:owner'), journalKey);
  expect(await checkpoint.jsonValue()).toBe(true);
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
  // Keep the old writer from treating the competing operation as an ordinary
  // rebase; freeze in the same frame that sees the asynchronous checkpoint.
  const interrupted = await page.waitForFunction(key => {
    const journal = sessionStorage.getItem(key);
    if (!journal?.includes('simple:owner')) return;
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    return journal;
  }, journalKey);
  expect(await interrupted.jsonValue()).toContain('simple:owner');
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

for (const mode of ['on', 'off']) test(`an unrelated failed owner keeps strict absence unconfirmed but allows saved-only removal (refresh ${mode})`, async ({ page }) => {
  await seedTopology(page);
  const failed = await wireFixture(page, { failedOwner: true });
  failed.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&refresh=${mode}`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.text).toContain('Unconfirmed / last seen');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  expect((await scene(page)).cards.find(card => card.text.includes('Owner'))?.bins).toEqual([]);
  await page.unrouteAll();
  const empty = await wireFixture(page, { empty: true });
  empty.unlock();
  await page.reload();
  await expect(page.locator('[data-discovery-toggle]')).toHaveAttribute('aria-label', 'Discovery details: 0 nodes');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins).toEqual(['Remove Old Peer from saved map']);
  expect([...empty.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
});

test('removing a saved card with refresh off clears its durable presence history', async ({ page }) => {
  await seedTopology(page);
  const presenceKeys = (seed = false) => page.evaluate(async ({ pathname, old, other, seed }) => {
    const module = '/src/experiments/konva-canvas/remembered-presence-store.ts';
    const { openRememberedPresenceStore } = await import(module) as typeof PresenceStore;
    const presence = openRememberedPresenceStore(window, pathname);
    if (seed) await presence.checkpoint(new Map([old, other].map(key => [key, { source: 'http', lastConfirmedAt: Date.now() - 1000 }])), () => true);
    return [...(await presence.read()).keys()].sort();
  }, { pathname: TOPOLOGY, old: OLD, other: NEW, seed });
  expect(await presenceKeys(true)).toEqual([NEW, OLD].sort());

  const empty = await wireFixture(page, { empty: true });
  empty.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&refresh=off`);
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  const oldPeer = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.click(oldPeer.x, oldPeer.y);
  await openNodeMenu(bindingList(page, 'Old Peer'));
  await page.getByRole('button', { name: 'Remove from saved map', exact: true }).click();
  await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Remove from saved map', exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Old Peer removed from the saved map.' })).toBeVisible();
  await expect.poll(() => presenceKeys()).toEqual([NEW]);
  await page.reload();
  await expect.poll(async () => (await scene(page)).cards.map(card => card.text).join('\n')).toContain('New Peer');
  expect((await scene(page)).cards.some(card => card.text.includes('Old Peer'))).toBe(false);
  expect(await presenceKeys()).toEqual([NEW]);
});

test('committed Forget clears only the reviewed presence when the view is disposed before acknowledgement', async ({ page, context }) => {
  await context.route(url => url.origin !== origin, route => route.abort());
  const reader = await context.newPage();
  await navigate(reader);
  expect(await savedPresence(reader, TOPOLOGY, [OLD, NEW])).toEqual([NEW, OLD].sort());
  expect(await savedPresence(reader, '/nodes.html', [OLD])).toEqual([OLD]);
  await seedTopology(page);
  (await wireFixture(page, { empty: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&health=off`);
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const point = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.click(point.x, point.y);
  await page.locator('[data-remove-saved-selection]').click();
  const transaction = await holdLayoutTransaction(page, true);
  try {
    await page.locator('[data-remembered-confirmation]').getByRole('button', { name: 'Remove from saved map', exact: true }).click();
    await expect.poll(transaction.finished).toBe('complete');
    await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); });
    await expect(page.locator('.canvas-stage')).toHaveCount(0);
  } finally { await transaction.release(); }

  await expect.poll(() => savedPresence(reader, TOPOLOGY)).toEqual([NEW]);
  expect(await savedPresence(reader, '/nodes.html')).toEqual([OLD]);
  expect(await reader.evaluate(async ({ path, key }) => (await window.rememberedFixture.store(path).read()).layout?.cards.has(key),
    { path: TOPOLOGY, key: OLD })).toBe(false);
});

for (const mode of ['on', 'off']) test(`a binding save during removal confirmation requires fresh review (refresh ${mode})`, async ({ page }) => {
  await seedTopology(page);
  const live = await wireFixture(page, { failedOwner: true });
  live.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&refresh=${mode}`);
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  const oldPeer = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.click(oldPeer.x, oldPeer.y);
  await openNodeMenu(bindingList(page, 'Old Peer'));
  await page.getByRole('button', { name: 'Remove from saved map', exact: true }).click();
  const dialog = page.locator('[data-remembered-confirmation]');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nodel-local-binding-invalidation-v1', {
    detail: JSON.stringify({ version: 1, scope: 'nodel-root', id: 'a'.repeat(32), name: 'Owner' })
  })));
  await dialog.getByRole('button', { name: 'Remove from saved map', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Nothing removed.' })).toBeVisible();
  expect((await scene(page)).cards.some(card => card.text.includes('Old Peer'))).toBe(true);
  if (mode === 'off') {
    await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins).toEqual([]);
    expect(live.requests.filter(row => row === 'GET /nodes/Owner/REST/remote')).toHaveLength(1);
  }
  await install(page);
  expect(await page.evaluate(async ({ path, key }) => (await window.rememberedFixture.store(path).read()).layout?.cards.has(key),
    { path: TOPOLOGY, key: OLD })).toBe(true);
});

test('both unreadable node lists protect saved cards until a successful retry, including a valid empty inventory', async ({ page }) => {
  await seedTopology(page);
  const unavailable = await wireFixture(page, { failInventory: true });
  unavailable.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  expect((await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins ?? []).toEqual([]);
  expect((await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.text).toContain('Unconfirmed / last seen');
  const oldPeer = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.click(oldPeer.x, oldPeer.y);
  const oldMenu = bindingList(page, 'Old Peer');
  await openNodeMenu(oldMenu);
  await expect(oldMenu).toContainText('Neither node list could be read. Refresh topology to retry.');

  await page.unrouteAll();
  const retry = await wireFixture(page, { empty: true });
  retry.unlock();
  await page.locator('[data-discovery-toggle]').click();
  await page.locator('[data-refresh-topology]').click();
  await expect(page.locator('[data-discovery-toggle]')).toHaveAttribute('aria-label', 'Discovery details: 0 nodes');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  expect([...retry.requests].sort()).toEqual(['GET /REST', 'POST /REST/nodeURLs']);
});

test('selection cleanup reviews only removable cards, cancels safely, and guards Delete by focus and confirmation scope', async ({ page }) => {
  await seedTopology(page);
  const failed = await wireFixture(page, { failedOwner: true });
  failed.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('scheduler settled');
  await expect.poll(async () => (await scene(page)).cards.find(card => card.text.includes('Old Peer'))?.bins)
    .toEqual(['Remove Old Peer from saved map']);
  const canvas = page.locator('.canvas-stage');
  await page.getByRole('button', { name: 'Select tool' }).click();
  const owner = await physicalCardPoint(page, 'Owner'), oldPeer = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.click(owner.x, owner.y);
  await page.keyboard.down('Shift'); await page.mouse.click(oldPeer.x, oldPeer.y); await page.keyboard.up('Shift');
  await expect(page.locator('[data-selection-status]')).toHaveText('2 nodes selected');
  const remove = page.locator('[data-remove-saved-selection]');
  await expect(remove).toHaveAccessibleName('Remove from saved map (1)');
  await expect(remove.locator('.canvas-tool-label')).toHaveText('Remove (1)');
  await remove.click();
  const confirmation = page.locator('[data-remembered-confirmation]');
  await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await expect(confirmation.getByRole('button', { name: 'Remove from saved map', exact: true })).toHaveCount(1);
  await expect(confirmation).toContainText('Old Peer');
  await expect(confirmation).toContainText('1 live or referenced card');
  const beforeCancel = await scene(page);
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  expect((await scene(page)).cards).toEqual(beforeCancel.cards);
  await expect(page.locator('[data-selection-status]')).toHaveText('2 nodes selected');

  // Editable focus, modal focus, repeats, and an unmodified key elsewhere on
  // the page are not deletion requests; only the focused Select canvas is.
  await page.evaluate(() => {
    const input = document.createElement('input'); input.setAttribute('aria-label', 'Remove guard input'); document.body.append(input);
  });
  const input = page.getByRole('textbox', { name: 'Remove guard input' });
  await input.focus(); await page.keyboard.press('Delete');
  await expect(confirmation).toBeHidden();
  await input.evaluate(node => node.remove());
  await page.getByRole('button', { name: 'Select tool' }).click();
  await canvas.focus();
  await expect(page.getByRole('button', { name: 'Select tool' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('canvas-stage'))).toBe(true);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('dialog[open]')].map(dialog => dialog.getAttribute('aria-label')))).toEqual([]);
  await canvas.dispatchEvent('keydown', { key: 'Delete', repeat: true });
  await page.keyboard.press('Shift+Delete');
  await expect(confirmation).toBeHidden();
  await page.keyboard.press('Delete');
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(confirmation).toBeHidden();

  await remove.click();
  await confirmation.getByRole('button', { name: 'Remove from saved map', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Old Peer removed from the saved map.' })).toBeVisible();
  await expect.poll(async () => (await scene(page)).cards.some(card => card.text.includes('Old Peer'))).toBe(false);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  // The retained referenced card is still present and selected; the saved
  // assignment is removed atomically with the forgotten history.
  expect((await scene(page)).cards.some(card => card.text.includes('Owner'))).toBe(true);
  await install(page);
  const saved = await page.evaluate(async ({ path, old }) => {
    const read = await window.rememberedFixture.store(path).read();
    return { old: read.layout?.cards.has(old), assignments: read.observations?.assignments.filter(row => row.ownerKey === old || row.targetKey === old).length };
  }, { path: TOPOLOGY, old: OLD });
  expect(saved).toEqual({ old: false, assignments: 0 });
  expect(failed.requests.filter(request => !/^(GET |POST \/REST\/nodeURLs(ForNode)?$)/u.test(request))).toEqual([]);
  await page.reload();
  await expect.poll(async () => (await scene(page)).cards.some(card => card.text.includes('Owner'))).toBe(true);
  expect((await scene(page)).cards.some(card => card.text.includes('Old Peer'))).toBe(false);
});

test('marquee confirms one atomic removal for multiple absent saved cards and persists the batch', async ({ page }) => {
  await seedSixForUndo(page, true);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const box = (await page.locator('.canvas-stage').boundingBox())!;
  const { start, end } = await page.evaluate(({ x, y }) => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva!.stages[0]!;
    const cards = stage.find('.topology-card'), scale = stage.scaleX();
    return {
      start: { x: x + stage.x() + Math.min(...cards.map(card => card.x())) * scale - 15,
        y: y + stage.y() + Math.min(...cards.map(card => card.y())) * scale - 15 },
      end: { x: x + stage.x() + Math.max(...cards.map(card => card.x() + card.find('Rect')[0]!.width())) * scale + 15,
        y: y + stage.y() + Math.max(...cards.map(card => card.y() + card.find('Rect')[0]!.height())) * scale + 15 }
    };
  }, { x: box.x, y: box.y });
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 7 }); await page.mouse.up();
  await expect(page.locator('[data-selection-status]')).toHaveText('6 nodes selected');
  const remove = page.locator('[data-remove-saved-selection]');
  await expect(remove).toHaveAccessibleName('Remove from saved map (6)');
  await remove.click();
  const confirmation = page.locator('[data-remembered-confirmation]');
  await expect(confirmation).toContainText('Remove 6 saved cards?');
  await expect(confirmation).toContainText('Alpha');
  await confirmation.getByRole('button', { name: 'Remove from saved map', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '6 cards removed from the saved map.' })).toBeVisible();
  await expect(page.locator('[data-selection-status]')).toHaveText('0 nodes selected');
  expect((await scene(page)).cards).toHaveLength(0);
  await page.reload();
  await install(page);
  await expect.poll(async () => (await scene(page)).cards).toHaveLength(0);
  const persisted = await page.evaluate(async () => (await window.rememberedFixture.store(location.pathname).read()).layout?.cards.size);
  expect(persisted).toBe(0);
});

test('batch forget abort is atomic and successful batch removes shared saved wires and staged edits', async ({ page }) => {
  await navigate(page, 'batch-forget');
  const result = await page.evaluate(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    const a = { key: 'simple:alpha', name: 'Alpha', lastSeenAt: 1 };
    const b = { key: 'simple:beta', name: 'Beta', lastSeenAt: 1 };
    const wire = { ownerKey: a.key, targetKey: b.key, kind: 'event', alias: 'Observe', endpoint: 'Ready' } as const;
    const id = JSON.stringify(['binding', a.key, 'event', 'simple:observe']);
    await store.read();
    await store.commit(0, { cards: new Map([[a.key, a], [b.key, b]]),
      positions: new Map([[a.key, { x: 1, y: 2, pinned: true }], [b.key, { x: 3, y: 4, pinned: true }]]),
      assignments: new Map([[id, wire]]) });
    const revoke = new AbortController(); let checks = 0;
    const aborted = await store.forgetMany(1, { keys: new Set([a.key, b.key]), signal: revoke.signal, check() {
      // Check 1 is the store's preflight. Check 2 is the first IndexedDB
      // authorization fence; abort before the transaction's final fence.
      if (++checks === 2) queueMicrotask(() => revoke.abort());
      return true;
    } });
    const afterAbort = await store.read();
    const committed = await store.forgetMany(1, { keys: new Set([a.key, b.key]), check: () => true },
      { positions: new Map([['simple:unrelated', { x: 9, y: 8, pinned: true }]]) });
    const afterCommit = await store.read();
    return { aborted: aborted.status, afterAbort: [afterAbort.revision, afterAbort.layout?.cards.size,
      afterAbort.observations?.assignments.map(row => row.targetKey)],
      committed: committed.status, afterCommit: [afterCommit.revision, afterCommit.layout?.cards.size,
        afterCommit.layout?.cards.get('simple:unrelated'), afterCommit.observations?.assignments.map(row => row.targetKey)] };
  });
  expect(result).toEqual({ aborted: 'obsolete', afterAbort: [1, 2, ['simple:beta']], committed: 'committed',
    afterCommit: [2, 1, { x: 9, y: 8, pinned: true }, []] });
  await page.reload();
  await install(page);
  const persisted = await page.evaluate(async () => {
    const read = await window.rememberedFixture.store(location.pathname).read();
    return [read.layout?.cards.size, read.layout?.cards.get('simple:unrelated'), read.observations?.assignments.map(row => row.targetKey)];
  });
  expect(persisted).toEqual([1, { x: 9, y: 8, pinned: true }, []]);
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

interface DownloadedLayout {
  cards: { key: string; x: number; y: number; pinned: boolean }[];
  camera?: { cx: number; cy: number; scale: number };
  routes?: { fingerprint: string; ownerKey: string; targetKey: string; geometry: RememberedRouteGeometry }[];
  representations?: Record<string, Model.PendingRepresentation>;
  sizes?: unknown[];
  wireStyle?: string;
}

const savedDevice = 'Export saved device layout';
const currentView = 'Export current view only';
async function exportPageLayout(page: Page, name = savedDevice): Promise<DownloadedLayout> {
  const dialog = await openPortableLayoutControls(page);
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name, exact: true }).click();
  const result = await downloaded;
  expect(result.suggestedFilename()).toBe('topology-layout.json');
  await closePortableLayoutControls(page);
  return JSON.parse(await readFile(await result.path(), 'utf8')) as DownloadedLayout;
}

test('confirmed retarget leaves dormant representations alone; Forget removes incident rows', async ({ page, context }) => {
  await page.setViewportSize({ width: 1460, height: 980 });
  await seedTopology(page);
  const patched = await page.evaluate(async ({ pathname, ownerKey, targetKey }) => {
    const modelPath = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const { canonicalRouteIdentity, rememberRepresentation, routeFingerprintInput } = await import(modelPath) as typeof Model;
    const store = window.rememberedFixture.store(pathname);
    const { revision } = await store.read();
    const old = canonicalRouteIdentity({ kind: 'action', ownerKey, targetKey, alias: 'Power', endpoint: 'On' })!;
    const pending = rememberRepresentation({ ...old, aliasKey: 'simple:later' }, 'branch');
    return store.commitLayout(revision!, { representations: new Map([[routeFingerprintInput(old), rememberRepresentation(old, 'flag')]]),
      pendingRepresentations: new Map([[pending.fingerprint, { ownerKey, targetKey, representation: pending.representation }]]) });
  }, { pathname: TOPOLOGY, ownerKey: OWNER, targetKey: OLD });
  expect(patched.status).toBe('committed');
  const network = await wireFixture(page, { holdOwner: true, mode: 'retarget' });
  try {
    await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
    await expect(page.locator('[data-fixture-summary]')).toContainText('2 last-known wires');
    network.unlock();
    await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires · 0 last-known wires');
    await awaitDirectWires(page, 1);
    const reader = await context.newPage();
    await navigate(reader);
    const read = () => reader.evaluate(async path => {
      const { layout } = await window.rememberedFixture.store(path).read();
      return { resolved: layout?.representations?.size ?? 0, pending: layout?.pendingRepresentations?.size ?? 0 };
    }, TOPOLOGY);
    await expect.poll(read).toEqual({ resolved: 1, pending: 1 });
    const old = await physicalCardPoint(page, 'Old Peer');
    await page.mouse.click(old.x, old.y);
    const list = bindingList(page, 'Old Peer');
    await openNodeMenu(list);
    await list.getByRole('button', { name: 'Remove from saved map' }).click();
    await page.locator('dialog[data-remembered-confirmation]').getByRole('button', { name: 'Remove from saved map' }).click();
    await expect.poll(read).toEqual({ resolved: 0, pending: 0 });
  } finally { network.unlock(); }
});

test('resize transaction publishes after save, exact policy is the latest one-step Undo, and local failures are retryable', async ({ page, context }) => {

  const reader = await context.newPage();
  await navigate(reader);
  const live = await wireFixture(page, {});
  live.unlock();
  const url = `${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`;
  await page.goto(url);
  await awaitDirectWires(page, 1);
  const disk = () => reader.evaluate(async ({ path, key }) => {
    const { layout } = await window.rememberedFixture.store(path).read();
    return { size: layout?.sizes?.get(key), position: layout?.cards.get(key) };
  }, { path: TOPOLOGY, key: OWNER });
  const owner = async () => (await scene(page)).cards.find(card => card.text[0] === 'Owner')!;
  const panel = page.locator('#topology-binding-chooser');
  const inspect = async () => {
    const point = await physicalCardPoint(page, 'Owner');
    await page.mouse.click(point.x, point.y);
    await expect(panel).toBeVisible();
  };
  const resize = async (rows: number) => {
    await openCardSize(panel);
    const input = panel.getByRole('spinbutton', { name: 'Custom physical port rows' });
    await input.fill(String(rows));
    await input.press('Enter');
  };
  await inspect();
  const before = await owner(), routes = await rememberedHitPaths(page);
  const gate = await holdLayoutTransaction(page);
  await resize(21);
  await expect.poll(gate.started).toBe(true);
  expect(await owner()).toEqual(before);
  await gate.release();
  await expect.poll(async () => (await owner()).height).toBe(110 + 21 * 26);
  expect((await disk()).size).toEqual({ mode: 'custom', rows: 21 });
  await expect(page.getByRole('button', { name: 'Undo last resize' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Undo last resize' }).click();
  await expect.poll(async () => (await owner()).height).toBe(before.height);
  await awaitDirectWires(page, 1);
  expect(await rememberedHitPaths(page)).toEqual(routes);
  expect((await disk()).size).toBeUndefined();

  await inspect();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === 'sizes') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Resize quota', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await resize(23);
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  expect(await owner()).toEqual(before);
  expect((await disk()).size).toBeUndefined();
  await retry.click();
  await expect.poll(async () => (await owner()).height).toBe(110 + 23 * 26);
  expect((await disk()).size).toEqual({ mode: 'custom', rows: 23 });
  await page.reload();
  await expect.poll(async () => (await owner())?.height).toBe(110 + 23 * 26);
  await awaitDirectWires(page, 1);
  await page.getByRole('button', { name: 'Reset view' }).click();
  // A change of policy without any physical change must still replace Undo.
  await inspect();
  await openCardSize(panel);
  await panel.getByRole('button', { name: 'Compact', exact: true }).click();
  await expect.poll(async () => (await disk()).size?.mode).toBe('compact');
  const compactHeight = (await owner()).height!;
  await resize((compactHeight - 110) / 26);
  await expect.poll(async () => (await disk()).size?.mode).toBe('custom');
  expect((await owner()).height).toBe(compactHeight);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Undo last resize' }).click();
  await expect.poll(async () => (await disk()).size?.mode).toBe('compact');
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
  const peer = await physicalCardPoint(page, 'New Peer');
  await page.mouse.move(peer.x, peer.y); await page.mouse.down(); await page.mouse.move(peer.x + 190, peer.y + 120, { steps: 5 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  await inspect();
  await resize(12);
  await expect(page.getByRole('button', { name: 'Undo last resize' })).toBeEnabled();
  const preArrangeHeight = (await owner()).height;
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Arrange by connections' }).click();
  const dialog = page.locator('[data-topology-arrange-dialog]');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
  expect((await disk()).size).toEqual({ mode: 'custom', rows: 12 });
  expect((await owner()).height).toBe(110 + 12 * 26);
  await page.getByRole('button', { name: 'Undo last arrangement' }).click();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
  expect((await owner()).height).toBe(preArrangeHeight);
  expect(live.requests.every(request => /^(?:GET |POST \/REST\/nodeURLs$)/u.test(request))).toBe(true);
});

test('resize onto an overflow rail and Undo preserve dormant route data through export and reload', async ({ page, context }) => {
  const reader = await context.newPage();
  await navigate(reader);
  const seeded = await reader.evaluate(async ({ path, owner, target }) => {
    const modelPath = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const model = await import(modelPath) as typeof Model;
    const power: Model.RememberedAssignment = { ownerKey: owner, targetKey: target, kind: 'action', alias: 'Power', endpoint: 'Start' };
    const aux = { ...power, alias: 'Aux' };
    const id = model.assignmentKey(power);
    const route: Model.RememberedRoutePreference = { ...model.canonicalRouteIdentity(power)!, geometry: {
      version: 1, family: 'corridor', source: { side: 'right', point: { x: 258, y: 225 } }, target: { side: 'left', point: { x: 740, y: 225 } },
      sourceLead: { x: 282, y: 225 }, targetLead: { x: 716, y: 225 }, bends: []
    } };
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const result = await store.commit(revision!, {
      cards: new Map([[owner, { key: owner, name: 'Owner', lastSeenAt: Date.now() }], [target, { key: target, name: 'New Peer', lastSeenAt: Date.now() }]]),
      assignments: new Map([aux, power].map(assignment => [model.assignmentKey(assignment), assignment])),
      positions: new Map([[owner, { x: 40, y: 100, pinned: true }], [target, { x: 740, y: 126, pinned: true }]]),
      sizes: new Map([[owner, { mode: 'custom', rows: 2 }], [target, { mode: 'custom', rows: 2 }]]), routes: new Map([[id, route]])
    });
    if (result.status !== 'committed') throw new Error('Could not seed the straight corridor');
    return { id, route };
  }, { path: TOPOLOGY, owner: OWNER, target: NEW });
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local`);
  await awaitDirectWires(page, 2);
  const initialInk = await rememberedHitPaths(page);
  const before = await exportPageLayout(page, 'Export layout');
  expect(before.routes).toHaveLength(1);
  const owner = await physicalCardPoint(page, 'Owner');
  await page.mouse.click(owner.x, owner.y);
  const panel = bindingList(page, 'Owner');
  await openCardSize(panel);
  const rows = panel.getByRole('spinbutton', { name: 'Custom physical port rows' });
  await rows.fill('1');
  await rows.press('Enter');
  const undo = page.getByRole('button', { name: 'Undo last resize' });
  await expect(undo).toBeEnabled();
  // Resizing changes layout only; saved route data remains dormant.
  const resized = await routeDisk(reader);
  expect(new Map(resized.routes).get(seeded.id)).toEqual(seeded.route);
  expect(new Map(resized.sizes).get(OWNER)).toEqual({ mode: 'custom', rows: 1 });
  await awaitDirectWires(page, 2);
  expect(await rememberedHitPaths(page)).not.toEqual(initialInk);
  await panel.getByRole('button', { name: 'Close' }).click();
  await undo.click();
  await expect.poll(async () => new Map((await routeDisk(reader)).sizes).get(OWNER)).toEqual({ mode: 'custom', rows: 2 });
  await awaitDirectWires(page, 2);
  expect(await rememberedHitPaths(page)).toEqual(initialInk);
  expect((await exportPageLayout(page, 'Export layout')).routes).toEqual(before.routes);
  const restored = await routeDisk(reader);
  expect(new Map(restored.routes).get(seeded.id)).toEqual(seeded.route);
  expect(new Map(restored.sizes).get(OWNER)).toEqual({ mode: 'custom', rows: 2 });
  await page.reload();
  await awaitDirectWires(page, 2);
  expect((await exportPageLayout(page, 'Export layout')).routes).toEqual(before.routes);
});

test('resize waits for delayed IDB pin, reservation and exact prior size before saving or undoing', async ({ page, context }) => {

  const observer = await context.newPage();
  await navigate(observer);
  expect(await observer.evaluate(async ({ path, key }) => {
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, {
      positions: new Map([[key, { x: 0, y: 0, pinned: true }]]), sizes: new Map([[key, { mode: 'custom', rows: 4 }]])
    })).status;
  }, { path: TOPOLOGY, key: OWNER })).toBe('committed');
  (await wireFixture(page, {})).unlock();
  const release = await holdInitialIndexedDb(page, false, true);
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 live wires');
  await awaitDirectWires(page, 1);
  const baseline = await cardFootprint(page, 'Owner');
  const point = await physicalCardPoint(page, 'Owner');
  await page.mouse.click(point.x, point.y);
  const panel = bindingList(page, 'Owner');
  await openCardSize(panel);
  const input = panel.getByRole('spinbutton', { name: 'Custom physical port rows' });
  await input.fill('16'); await input.press('Enter');
  expect(await cardFootprint(page, 'Owner')).toEqual(baseline);
  await release();
  await expect(page.locator('[data-topology-layout-status]')).toHaveText('Layout saved.');
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: baseline!.x, y: baseline!.y, height: 526 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Undo last resize' }).click();
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: baseline!.x, y: baseline!.y, height: 214 });
  expect(await observer.evaluate(async ({ path, key }) => {
    const { layout } = await window.rememberedFixture.store(path).read();
    return { pin: layout?.cards.get(key)?.pinned, size: layout?.sizes?.get(key) };
  }, { path: TOPOLOGY, key: OWNER })).toEqual({ pin: true, size: { mode: 'custom', rows: 4 } });
});

test('mounted Custom refits around imported blocker and Undo reverses dependent growth', async ({ page }) => {

  const blocker = 'simple:newpeer';
  await navigate(page);
  expect(await page.evaluate(async ({ path, owner, blocker }) => {
    const store = window.rememberedFixture.store(path), { revision } = await store.read();
    return (await store.commit(revision!, { positions: new Map([[owner, { x: 0, y: 0, pinned: true }], [blocker, { x: 450, y: 242, pinned: false }]]),
      sizes: new Map([[owner, { mode: 'custom', rows: 24 }]]), camera: { cx: 270, cy: 360, scale: .75 } })).status;
  }, { path: TOPOLOGY, owner: OWNER, blocker })).toBe('committed');
  (await wireFixture(page, {})).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
  await awaitDirectWires(page, 1);
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 0, y: 0, height: 734 });
  await openPortableLayoutControls(page);
  await page.getByLabel('Import layout file').setInputFiles({ name: 'blocker.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'nodel-topology-layout', version: 2, cards: [{ key: blocker, x: 0, y: 242, pinned: true }]
  })) });
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.locator('.portable-layout-status')).toHaveText('Layout merge applied.');
  await closePortableLayoutControls(page);
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 0, y: 0, height: 214 });
  const p = await physicalCardPoint(page, 'New Peer');
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 330, p.y, { steps: 6 }); await page.mouse.up();
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ height: 734 });
  await page.getByRole('button', { name: 'Undo last move' }).click();
  await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 0, y: 0, height: 214 });
  expect(await cardFootprint(page, 'New Peer')).toMatchObject({ x: 0, y: 242 });
  const layout = await exportPageLayout(page, 'Export layout');
  expect(layout.sizes).toEqual([{ key: OWNER, mode: 'custom', rows: 24 }]);
  expect(layout.cards).toContainEqual({ key: blocker, x: 0, y: 242, pinned: true });
});

test('resize save lease blocks native, wheel and keyboard paging until the cut publishes', async ({ page }) => {

  await navigate(page);
  expect(await page.evaluate(async ({ path, owner }) => {
    const store = window.rememberedFixture.store(path), { revision } = await store.read();
    return (await store.commit(revision!, { positions: new Map([[owner, { x: 0, y: 0, pinned: true }], ['simple:peer', { x: 450, y: 0, pinned: true }]]),
      sizes: new Map([['simple:peer', { mode: 'custom', rows: 4 }]]), camera: { cx: 320, cy: 260, scale: .75 } })).status;
  }, { path: TOPOLOGY, owner: OWNER })).toBe('committed');
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Peer: {} } } });
    if (pathname === '/nodes/Peer/REST/remote') return route.fulfill({ json: { actions: Object.fromEntries(Array.from({ length: 20 }, (_, i) =>
      [`Alias ${i}`, { node: 'Owner', action: `Receive ${i}` }])), events: {} } });
    if (pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
    return route.fulfill({ json: pathname.startsWith('/nodes/') ? {} : [] });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0&portWindows=D`);
  await awaitDirectWires(page, 20);
  const ports = async () => (await scene(page)).cards.find(card => card.text[0] === 'Peer')!.text.filter(label => label.startsWith('Alias '));
  const p = await physicalCardPoint(page, 'Peer');
  await page.mouse.click(p.x, p.y);
  const next = page.getByRole('button', { name: 'Next right port page' });
  await expect(next).toBeEnabled();
  const original = await ports();
  expect(original).toHaveLength(4);
  const ownerBefore = await cardFootprint(page, 'Owner');
  const grip = await page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: NativeShape[] } }).Konva.stages[0]!;
    const card = stage.find('.topology-card').find(card => card.find('Text').some(label => label.text() === 'Owner'))!;
    const box = document.querySelector('.konvajs-content')!.getBoundingClientRect(), body = card.find('Rect')[0]!;
    return { x: box.left + stage.x() + stage.scaleX() * (card.x() + body.width() / 2),
      y: box.top + stage.y() + stage.scaleX() * (card.y() + body.height()) - 7 };
  });
  const gate = await holdLayoutTransaction(page, true, true);
  await page.mouse.move(grip.x, grip.y); await page.mouse.down(); await page.mouse.move(grip.x, grip.y + 60); await page.mouse.up();
  try {
    await expect.poll(gate.finished).toBe('complete');
    expect(await cardFootprint(page, 'Owner')).toEqual(ownerBefore);
    await next.press('Enter');
    expect(await ports()).toEqual(original);
    await page.locator('.canvas-stage').press('PageDown');
    expect(await ports()).toEqual(original);
    await page.mouse.move(p.x + 45, p.y + 100); await page.mouse.wheel(0, 310);
    expect(await ports()).toEqual(original);
  } finally { await gate.release(); }
  await expect(page.getByRole('button', { name: 'Undo last resize' })).toBeEnabled();
  expect(await ports()).toEqual(original);
  await next.press('Enter');
  await expect.poll(ports).not.toEqual(original);
  await awaitDirectWires(page, 20);
});

for (const evidence of ['incomplete', 'authoritative'] as const) {
  test(`Fit all ${evidence} evidence ${evidence === 'incomplete' ? 'keeps' : 'reclaims'} remembered rows`, async ({ page }) => {

    await navigate(page);
    expect(await page.evaluate(async ({ path, owner }) => {
      const store = window.rememberedFixture.store(path), { revision } = await store.read(), peer = 'simple:peer';
      const assignments: Model.RememberedAssignment[] = Array.from({ length: 24 }, (_, i) => ({ ownerKey: owner, targetKey: peer,
        kind: 'action', alias: `Alias ${i}`, endpoint: 'Receive' }));
      return (await store.commit(revision!, { cards: new Map([[owner, { key: owner, name: 'Owner', lastSeenAt: 1 }], [peer, { key: peer, name: 'Peer', lastSeenAt: 1 }]]),
        positions: new Map([[owner, { x: 0, y: 0, pinned: true }], [peer, { x: 450, y: 0, pinned: true }]]),
        sizes: new Map([[owner, { mode: 'expand' }]]), assignments: new Map(assignments.map((row, i) => [JSON.stringify(['binding', owner, 'action', `simple:alias${i}`]), row])) })).status;
    }, { path: TOPOLOGY, owner: OWNER })).toBe('committed');
    let unlock!: () => void;
    const held = new Promise<void>(resolve => { unlock = resolve; });
    await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
      const { pathname } = new URL(route.request().url());
      await held;
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Peer: {} } } });
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: { 'Alias 0': { node: 'Peer', action: 'Receive' },
        ...(evidence === 'incomplete' ? { Broken: { node: 'Peer', action: 42 } } : {}) }, events: {} } });
      if (pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
      return route.fulfill({ json: pathname.startsWith('/nodes/') ? {} : [] });
    });
    try {
      await page.goto(`${origin}${TOPOLOGY}?source=local&previewMs=0`);
      await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ height: 734 });
      unlock();
      await expect(page.locator('[data-fixture-summary]')).toContainText(evidence === 'incomplete' ? '0 live wires · 24 last-known wires' : '1 live wires · 0 last-known wires');
      if (evidence === 'incomplete') await expect(page.locator('[data-fixture-summary]')).toContainText('1 invalid');
      await expect.poll(() => cardFootprint(page, 'Owner')).toMatchObject({ x: 0, y: 0, height: evidence === 'incomplete' ? 734 : 136 });
    } finally { unlock(); }
  });
}

test('custom size v2 roundtrip into a fresh profile before discovery: pin, blocked growth and exact assignment', async ({ browser, page }) => {

  const key = 'simple:blocker', peer = 'simple:newpeer';
  const url = `${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`;
  await navigate(page);
  expect(await page.evaluate(async ({ path, owner, peer, key }) => {
    const module = '/src/experiments/konva-canvas/remembered-map-model.ts';
    const { assignmentKey, canonicalRouteIdentity } = await import(module) as typeof Model;
    const binding = { ownerKey: owner, targetKey: peer, kind: 'action' as const, alias: 'ExactAlias', endpoint: 'ExactEndpoint' };
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    return (await store.commit(revision!, {
      positions: new Map([[owner, { x: 0, y: 0, pinned: true }], [peer, { x: 450, y: 0, pinned: true }], [key, { x: 0, y: 242, pinned: false }]]),
      sizes: new Map([[owner, { mode: 'custom', rows: 24 }], [key, { mode: 'custom', rows: 0 }]]), camera: { cx: 320, cy: 300, scale: .75 },
      routes: new Map([[assignmentKey(binding), { ...canonicalRouteIdentity(binding)!, geometry: {
        version: 1, family: 'corridor', source: { side: 'right', point: { x: 218, y: 99 } }, target: { side: 'left', point: { x: 450, y: 99 } },
        sourceLead: { x: 242, y: 99 }, targetLead: { x: 426, y: 99 }, bends: [
          { x: 260, y: 99 }, { x: 260, y: 50 }, { x: 400, y: 50 }, { x: 400, y: 99 }
        ]
      } }]])
    })).status;
  }, { path: TOPOLOGY, owner: OWNER, peer, key })).toBe('committed');
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(url);
  const exported = await exportPageLayout(page);
  expect(exported).toMatchObject({ version: 2, sizes: expect.arrayContaining([{ key: OWNER, mode: 'custom', rows: 24 }]) });
  expect(exported.routes).toHaveLength(1);
  const second = await browser.newContext();
  try {
    const recipient = await second.newPage();
    let unlock!: () => void;
    const hold = new Promise<void>(resolve => { unlock = resolve; });
    const requests: string[] = [];
    await recipient.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
      const { pathname } = new URL(route.request().url());
      requests.push(`${route.request().method()} ${pathname}`);
      await hold;
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, 'New Peer': {}, Blocker: {} } } });
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: { ExactAlias: { node: 'New Peer', action: 'ExactEndpoint' } }, events: {} } });
      if (pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
      return route.fulfill({ json: pathname.startsWith('/nodes/') ? {} : [] });
    });
    try {
      await recipient.goto(url);
      await openPortableLayoutControls(recipient);
      const input = recipient.getByLabel('Import layout file');
      const file = { name: 'sizes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) };
      await input.setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify({ ...exported, sizes: [{ key: OWNER, mode: 'custom', rows: 1.5 }] })) });
      await expect(recipient.getByText('Import rejected: invalid preference.', { exact: true })).toBeVisible();
      await input.setInputFiles(file);
      await recipient.getByRole('button', { name: 'Apply merge' }).click();
      await expect(recipient.getByText('Layout merge applied.', { exact: true })).toBeVisible();
      expect((await scene(recipient)).cards).toHaveLength(0);
      await closePortableLayoutControls(recipient);
      unlock();
      await awaitDirectWires(recipient, 1);
      await expect.poll(() => cardFootprint(recipient, 'Owner')).toMatchObject({ x: 0, y: 0, height: 214, right: 1 });
      const blocker = await physicalCardPoint(recipient, 'Blocker');
      await recipient.mouse.move(blocker.x, blocker.y); await recipient.mouse.down();
      await recipient.mouse.move(blocker.x - 260, blocker.y, { steps: 6 }); await recipient.mouse.up();
      await expect.poll(() => cardFootprint(recipient, 'Owner')).toMatchObject({ x: 0, y: 0, height: 734, right: 1 });
      await awaitDirectWires(recipient, 1);
      const reexport = await exportPageLayout(recipient, 'Export layout');
      expect(reexport.sizes).toEqual(exported.sizes);
      expect(reexport.camera).toEqual(exported.camera);
      expect(reexport.cards.find(row => row.key === OWNER)).toEqual({ key: OWNER, x: 0, y: 0, pinned: true });
      expect(reexport.routes?.map(row => row.fingerprint)).toEqual(exported.routes?.map(row => row.fingerprint));
      await install(recipient);
      await expect.poll(() => recipient.evaluate(async path => (await window.rememberedFixture.store(path).read()).observations?.assignments, TOPOLOGY))
        .toEqual([expect.objectContaining({ ownerKey: OWNER, targetKey: peer, alias: 'ExactAlias', endpoint: 'ExactEndpoint' })]);
      await expect.poll(() => recipient.evaluate(async path => {
        const { layout } = await window.rememberedFixture.store(path).read();
        return { stored: layout?.routes?.size ?? 0, dormant: layout?.pendingRoutes?.size ?? 0 };
      }, TOPOLOGY)).toEqual({ stored: 0, dormant: 1 });
      expect(requests.every(request => /^(?:GET |POST \/REST\/nodeURLs$)/u.test(request))).toBe(true);
    } finally { unlock(); }
  } finally { await second.close(); }
});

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
  expect(await exportPageLayout(page)).toEqual({ format: 'nodel-topology-layout', version: 2, sourcePage: TOPOLOGY,
    cards: [{ key: NEW, x: 760, y: 78, pinned: true }, { key: OLD, x: 395, y: 78, pinned: true }, { key: OWNER, x: 30, y: 78, pinned: true }],
    camera: { cx: 490, cy: 280, scale: 0.85 } });
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual(['open:existing', 'tx:readonly', 'section:layout', 'section:routes', 'section:pendingRoutes',
    'section:sizes', 'section:representations', 'section:pendingRepresentations', 'section:areas']);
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
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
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
    await openPortableLayoutControls(page);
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
  await openPortableLayoutControls(page);
  await page.getByRole('button', { name: savedDevice, exact: true }).click();
  await expect(page.getByText(/No saved device layout for this page/)).toBeVisible();
  expect(await exportPageLayout(page, currentView)).toMatchObject({ cards: [{ key: 'simple:thispage', x: 825, y: 900, pinned: true }] });
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual(['open:existing', 'tx:readonly', 'section:layout', 'section:routes', 'section:pendingRoutes',
    'section:sizes', 'section:representations', 'section:pendingRepresentations', 'section:areas']);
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
      const stage = (window as unknown as { Konva?: { stages: (NativeShape & {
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
     const { rememberedMapScope } = await import(`${base}model.ts`) as typeof Model;
    const { RememberedMapWriter } = await import(`${base}writer.ts`) as typeof Writer;
    window.rememberedFixture = {
      rows: storage.REMEMBERED_DB_ROWS, dbName: storage.REMEMBERED_DB_NAME,
      writer: (store, revision, source) => new RememberedMapWriter(store, revision, () => undefined, 350, 1_000, source),
      store(pathname) {
        const scope = rememberedMapScope(pathname);
         return new RememberedMapStore(scope, storage.createIndexedDbRememberedAdapter());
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

for (const recovery of ['Retry', 'Apply without saving']) test(`P5 large Arrange: atomic quota rollback, then ${recovery}`, async ({ page, context }) => {

  const count = 402;
  await navigate(page, 'p5-seed');
  const seed = await page.evaluate(async ({ path, count }) => {
    const store = window.rememberedFixture.store(path);
    await store.read();
    const rows = Array.from({ length: count }, (_, i) => {
      const name = `Node${i.toString().padStart(3, '0')}`;
      const key = `simple:${name.toLowerCase()}`;
      return { key, name, lastSeenAt: Date.now(), point: { x: 900 * (i % 6), y: 720 * Math.floor(i / 6), pinned: false } };
    });
    return store.commit(0, { cards: new Map(rows.map(({ key, name, lastSeenAt }) => [key, { key, name, lastSeenAt }])),
      positions: new Map(rows.map(({ key, point }) => [key, point])), camera: { cx: 230, cy: 150, scale: 0.65 } });
  }, { path: TOPOLOGY, count });
  expect(seed.status).toBe('committed');
  const network = await wireFixture(page, { failInventory: true });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText(`${count} last-known cards`);
  const scene = () => page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: NativeShape[] } }).Konva?.stages[0];
    const scale = stage?.scaleX() ?? 1;
    return { camera: stage ? [(stage.width() / 2 - stage.x()) / scale, (stage.height() / 2 - stage.y()) / scale, scale] : [],
      cards: stage?.find('.topology-card').map(card => [card.id(), card.x(), card.y()]) };
  });
  const oldScene = await scene();
  expect(oldScene.cards).toHaveLength(count);
  const observer = await context.newPage();
  await navigate(observer, 'p5-observer');
  const readDisk = () => observer.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, cards: [...layout?.cards ?? []], camera: layout?.camera };
  }, TOPOLOGY);
  const oldDisk = await readDisk();
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    let puts = 0;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === 'layout' && ++puts === 20) {
        IDBObjectStore.prototype.put = original;
        throw new DOMException('Injected quota failure after earlier real requests', 'QuotaExceededError');
      }
      return original.call(this, value, key);
    };
  });
  await page.getByRole('button', { name: 'Arrange by connections' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('[data-topology-arrange-status]')).toContainText('quota');
  expect(await scene()).toEqual(oldScene);
  expect(await readDisk()).toEqual(oldDisk);
  await page.getByRole('button', { name: recovery, exact: true }).click();
  const saved = recovery === 'Retry';
  await expect(page.locator('[data-topology-layout-status]')).toContainText(saved ? 'Layout saved.' : 'Temporary layout');
  await expect(page.locator('[data-area-tool]')).toBeVisible();
  await expect(page.locator('[data-area-tool]')).toBeEnabled();
  const newScene = await scene();
  newScene.camera.forEach((value, i) => expect(value).toBeCloseTo(oldScene.camera[i]!, 8));
  expect(newScene.cards?.filter((row, i) => JSON.stringify(row) !== JSON.stringify(oldScene.cards?.[i])).length).toBeGreaterThan(400);
  const newDisk = await readDisk();
  if (saved) {
    expect(newDisk.revision).toBe(oldDisk.revision! + 1);
    expect(newDisk.cards).toHaveLength(count);
    expect(newDisk.camera).toEqual(oldDisk.camera);
  } else {
    expect(newDisk).toEqual(oldDisk);
    const exported = await exportPageLayout(page, 'Export layout');
    expect(exported.cards).toHaveLength(count);
  }
  if (saved) await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === 'layout') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Undo quota', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await page.getByRole('button', { name: 'Undo last arrangement' }).click();
  if (saved) {
    await expect(page.locator('[data-topology-arrange-status]')).toContainText('quota');
    expect(await scene()).toEqual(newScene);
    expect(await readDisk()).toEqual(newDisk);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
  }
  await expect(page.locator('[data-move-status]')).toHaveText('Arrangement undone');
  expect((await scene()).cards).toEqual(oldScene.cards);
  const restored = await readDisk();
  expect(restored.cards).toEqual(oldDisk.cards);
  expect(restored.revision).toBe(saved ? newDisk.revision! + 1 : oldDisk.revision);
  await page.reload();
  await expect(page.locator('[data-fixture-summary]')).toContainText(`${count} last-known cards`);
  expect(await readDisk()).toEqual(restored);
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
  await observer.close();
});

for (const [cards, wires] of [[6, 8], [1128, 1754]] as const) test(`4× throttled remembered Arrange settles on ${cards} cards / ${wires} wires`, async ({ page, context }) => {

  test.setTimeout(120_000);
  await navigate(page, 'throttled-arrange-seed');
  const seed = await page.evaluate(async ({ path, cards, wires }) => {
    // The remembered baseline harness uses this regular grid and mixed-direction wire sequence.
    const store = window.rememberedFixture.store(path);
    const { revision } = await store.read();
    const rows = Array.from({ length: cards }, (_, i) => ({ key: `simple:node${i}`, name: `Node${i}`, lastSeenAt: 1_700_000_000_000 }));
    const assignments: Model.RememberedAssignment[] = Array.from({ length: wires }, (_, i) => ({
      ownerKey: rows[i % cards]!.key, targetKey: rows[(i * 37 + 113) % cards]!.key,
      kind: i % 2 ? 'action' : 'event', alias: `Alias${i}`, endpoint: `Port${i}`
    }));
    return store.commit(revision!, {
      cards: new Map(rows.map(row => [row.key, row])),
      positions: new Map(rows.map((row, i) => [row.key, { x: i % 35 * 300, y: Math.floor(i / 35) * 190, pinned: false }])),
      assignments: new Map(assignments.map(row => [JSON.stringify(['binding', row.ownerKey, row.kind, `simple:${row.alias.toLowerCase()}`]), row])),
      camera: { cx: 450, cy: 290, scale: .6 }
    });
  }, { path: TOPOLOGY, cards, wires });
  expect(seed.status).toBe('committed');
  const observer = await context.newPage();
  await navigate(observer, 'throttled-arrange-readback');
  await page.bringToFront();
  const readDisk = () => observer.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, cards: [...layout?.cards ?? []], camera: layout?.camera };
  }, TOPOLOGY);
  (await wireFixture(page, { failInventory: true })).unlock();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText(`${wires} last-known wires`, { timeout: 75_000 });
  const stage = page.locator('.canvas-stage');
  await expect(stage).toHaveAttribute('data-route-ready', 'true', { timeout: 45_000 });
  const positions = async () => (await scene(page)).cards.map(({ id, x, y }) => [id, x, y]);
  const before = await positions(), oldDisk = await readDisk();
  expect(before).toHaveLength(cards);
  const arrange = page.getByRole('button', { name: 'Arrange by connections' });
  const dialog = page.locator('[data-topology-arrange-dialog]');
  const confirm = dialog.getByRole('button', { name: 'Confirm', exact: true });
  await arrange.click();
  if (cards === 6) {
    await expect(page.locator('[data-topology-layout-status]')).toHaveText('Arrange: no changes to preview.');
    await expect(page.locator('[data-topology-layout-status]')).toHaveText('');
    await expect(dialog).toBeHidden();
    await expect(dialog.locator('[data-topology-arrange-status]')).toHaveText('');
    expect(await positions()).toEqual(before);
    expect(await readDisk()).toEqual(oldDisk);
  } else {
    await expect(confirm).toBeEnabled({ timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await positions()).toEqual(before);
    expect(await readDisk()).toEqual(oldDisk);
    await arrange.click();
    await expect(confirm).toBeEnabled({ timeout: 15_000 });
    await confirm.click();
    await expect(page.locator('[data-topology-layout-status]')).toHaveText('Layout saved.', { timeout: 30_000 });
    const after = await positions();
    expect(after.filter((point, i) => point[1] !== before[i]?.[1] || point[2] !== before[i]?.[2]).length).toBeGreaterThan(256);
    const saved = await readDisk();
    expect(saved.revision).toBe(oldDisk.revision! + 1);
    expect(saved.cards).toHaveLength(cards);
    expect(saved.cards).not.toEqual(oldDisk.cards);
    expect(saved.camera).toEqual(oldDisk.camera);
    await page.getByRole('button', { name: 'Undo last arrangement' }).click();
    await expect(page.locator('[data-move-status]')).toHaveText('Arrangement undone', { timeout: 30_000 });
    expect(await positions()).toEqual(before);
    expect(await readDisk()).toEqual({ ...oldDisk, revision: saved.revision! + 1 });
  }
  await observer.close();
});

test('P6 preview policy, Escape, keyboard Undo and a newer move share one slot', async ({ page }) => {

  await navigate(page, 'p6-slot');
  await seedTopology(page, false);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  const stage = page.locator('.canvas-stage');
  const arrange = page.getByRole('button', { name: 'Arrange by connections' });
  const dialog = page.locator('[data-topology-arrange-dialog]');
  const before = await scene(page);
  await arrange.click();
  await expect(dialog.locator('[data-arrange-summary]')).toContainText(/Moved/i);
  await expect(dialog.locator('canvas')).toHaveCount(2);
  await dialog.getByLabel('Layout policy').selectOption('directional');
  await expect(dialog.locator('[data-arrange-review-policy]')).toHaveValue('directional');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(arrange).toBeFocused();
  expect(await scene(page)).toEqual(before);
  // Policy now lives inside the review, not in a separate toolbar picker.
  await arrange.click();
  await expect(dialog.getByLabel('Layout policy')).toHaveValue('automatic');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const originalOwner = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(originalOwner.x, originalOwner.y); await page.mouse.down();
  await page.mouse.move(originalOwner.x + 20, originalOwner.y + 10, { steps: 4 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  const manuallyMoved = await scene(page);
  await arrange.click();
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
  await stage.focus();
  await stage.press('Control+z');
  await expect(page.locator('[data-move-status]')).toHaveText('Arrangement undone');
  expect((await scene(page)).cards).toEqual(manuallyMoved.cards);
  await arrange.click();
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo last arrangement' })).toBeEnabled();
  const arranged = await scene(page);
  await page.locator('[data-view="reset"]').click();
  const point = await physicalCardPoint(page, 'Old Peer');
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 55, point.y + 20, { steps: 4 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
  await stage.focus();
  await stage.press('Meta+z');
  await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
  expect((await scene(page)).cards).toEqual(arranged.cards);
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();
});

const undoQuotaCases = [[true, 'Retry'], [false, 'Retry'], [true, 'Cancel'], [true, 'freeze during failed Retry']] as const;
for (const [remembered, recovery] of undoQuotaCases) test(`P6 ordinary Move Undo survives quota (${remembered ? 'IndexedDB' : 'rollback session'}, ${recovery})`, async ({ page, context }) => {

  await seedTopology(page, false);
  const network = await wireFixture(page, remembered ? { failInventory: true } : { mode: 'original' });
  network.unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=${remembered ? 'on' : 'off'}&previewMs=0`);
  await expect(page.locator('[data-fixture-summary]')).toContainText(remembered ? '3 last-known cards' : 'scheduler settled');
  const observer = remembered ? await context.newPage() : undefined;
  if (observer) await navigate(observer, 'p6-undo-quota-observer');
  const readLayout = async () => observer ? observer.evaluate(async ({ pathname, key }) => {
    const { layout } = await window.rememberedFixture.store(pathname).read();
    return layout?.cards.get(key) ?? null;
  }, { pathname: TOPOLOGY, key: OWNER }) : page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY);
  if (!remembered) await expect.poll(readLayout).not.toBeNull(); // Wait for the first session snapshot, not just the first paint.
  const before = (await scene(page)).cards;
  const initial = await readLayout();
  const point = await physicalCardPoint(page, 'Owner');
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 34, point.y + 29, { steps: 5 }); await page.mouse.up();
  const undo = page.getByRole('button', { name: 'Undo last move' });
  await expect(undo).toBeEnabled();
  await expect.poll(readLayout).not.toEqual(initial);
  const moved = (await scene(page)).cards;
  const movedLayout = await readLayout();
  expect(moved).not.toEqual(before);
  const failNextSave = (freeze: boolean) => page.evaluate(({ remembered, key, freeze }) => {
    if (remembered) {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value: unknown, row?: IDBValidKey) {
        if (Array.isArray(row) && row[1] === 'layout') {
          IDBObjectStore.prototype.put = original;
          if (freeze) window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
          throw new DOMException('Undo disk quota', 'QuotaExceededError');
        }
        return original.call(this, value, row);
      };
    } else {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, item: string, value: string) {
        if (item === key) {
          Storage.prototype.setItem = original;
          throw new DOMException('Undo session quota', 'QuotaExceededError');
        }
        return original.call(this, item, value);
      };
    }
  }, { remembered, key: LEGACY_KEY, freeze });
  await failNextSave(false);
  await auditLayoutInteraction(page);
  await undo.click();
  const dialog = page.getByRole('dialog', { name: 'Undo move' });
  await expect(dialog.locator('[data-topology-arrange-status]')).toContainText('quota');
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 1 node · Undo');
  expect((await scene(page)).cards).toEqual(moved);
  expect(await readLayout()).toEqual(movedLayout);
  expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual(['showModal', 'open attribute changed']);
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  if (recovery === 'Retry') {
    await retry.click();
    await expect(page.locator('[data-move-status]')).toHaveText('Move undone');
    await expect(undo).toBeDisabled();
    expect((await scene(page)).cards).toEqual(before);
    expect(await readLayout()).toEqual(initial);
  } else {
    if (recovery === 'Cancel') await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    else {
      const gate = await holdLayoutTransaction(page);
      await failNextSave(true);
      await retry.click();
      try { await expect.poll(gate.finished).toBe('abort'); }
      finally { await gate.release(); }
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    }
    await expect(dialog).toBeHidden();
    await expect(undo).toBeEnabled();
    expect((await scene(page)).cards).toEqual(moved);
    expect(await readLayout()).toEqual(movedLayout);
  }
  expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual(['showModal', 'open attribute changed', 'close', 'open attribute changed']);
  if (remembered) {
    await page.getByRole('button', { name: 'Arrange by connections' }).click();
    const review = page.getByRole('dialog', { name: 'Arrange cards?' });
    const picker = review.getByLabel('Layout policy');
    await expect(picker).toBeEnabled();
    await picker.selectOption('directional');
    await expect(review.locator('[data-arrange-review-policy]')).toHaveValue('directional');
    await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await observer?.close();
});

test('P6 rejects an external revision without restoring any arranged card', async ({ page, context }) => {

  await seedTopology(page, false);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('3 last-known cards');
  await page.getByRole('button', { name: 'Arrange by connections' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const undo = page.getByRole('button', { name: 'Undo last arrangement' });
  await expect(undo).toBeEnabled();
  const after = (await scene(page)).cards;
  const other = await context.newPage();
  await navigate(other, 'p6-stale');
  expect(await other.evaluate(async ({ pathname, key }) => {
    const store = window.rememberedFixture.store(pathname);
    const { revision } = await store.read();
    return store.mergeLayout(revision!, { cards: new Map([[key, { x: 900, y: 900, pinned: true }]]) });
  }, { pathname: TOPOLOGY, key: OWNER })).toMatchObject({ status: 'committed' });
  await auditLayoutInteraction(page);
  await undo.click();
  await expect(page.locator('[data-topology-arrange-status]')).toContainText('changed in another tab');
  const recovery = page.getByRole('dialog', { name: 'Undo Arrange' });
  await expect(recovery.getByRole('button', { name: 'Retry' })).toBeHidden();
  await expect(recovery.getByRole('button', { name: 'Apply without saving' })).toBeHidden();
  expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual(['showModal', 'open attribute changed']);
  expect((await scene(page)).cards).toEqual(after);
  await expect(undo).toBeDisabled();
  await other.close();
});

test('P5 bounds a real IndexedDB transaction queued behind another connection and permits a clean retry', async ({ page }) => {
  await navigate(page, 'p5-stall');
  const result = await page.evaluate(async () => {
    const base = '/src/experiments/konva-canvas/remembered-map-';
    const { createIndexedDbRememberedAdapter, REMEMBERED_DB_NAME, REMEMBERED_DB_ROWS } = await import(`${base}adapter.ts`) as typeof Adapter;
    const { RememberedMapStore } = await import(`${base}store.ts`) as typeof Store;
    const { rememberedMapScope } = await import(`${base}model.ts`) as typeof Model;
    const store = new RememberedMapStore(rememberedMapScope(location.pathname), createIndexedDbRememberedAdapter({ transactionTimeoutMs: 120 }));
    await store.read();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(REMEMBERED_DB_NAME);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const lock = db.transaction(REMEMBERED_DB_ROWS, 'readwrite');
    const rows = lock.objectStore(REMEMBERED_DB_ROWS);
    let hold = true;
    const unlock = new Promise<void>(resolve => { lock.oncomplete = () => resolve(); });
    function keepAlive() { if (hold) rows.get(['lock-fixture']).onsuccess = keepAlive; }
    keepAlive();
    const writer = window.rememberedFixture.writer(store, 0);
    const positions = new Map(Array.from({ length: 257 }, (_, i) => [`simple:node${i}`, { x: i, y: 80, pinned: false }]));
    try {
      const blocked = await writer.commitPositions(positions, () => true);
      hold = false;
      await unlock;
      const before = await window.rememberedFixture.store(location.pathname).read();
      const retried = await writer.commitPositions(positions, () => true);
      const after = await window.rememberedFixture.store(location.pathname).read();
      return { blocked, before: before.revision, retried, rows: after.layout?.cards.size };
    } finally { hold = false; writer.dispose(); db.close(); }
  });
  expect(result).toEqual({ blocked: { status: 'failed', warning: { section: 'storage', code: 'blocked' } },
    before: 0, retried: { status: 'committed', revision: 1 }, rows: 257 });
});

test('P5 reload cannot replay an older journal position over a committed batch replacement', async ({ page }) => {
  await navigate(page, 'p5-superseded');
  const path = '/src/experiments/konva-canvas/remembered-view-state.ts';
  const beforeReload = await page.evaluate(async ({ path, owner, unrelated }) => {
    const { RememberedViewState } = await import(path) as typeof ViewState;
    const state = new RememberedViewState();
     const journal = `nodel.topology-canvas.pending-edits.v2:${location.pathname}`;
    await state.read(new AbortController().signal);
    try {
      state.operatorPositionsSettled(new Map([[owner, { x: 10, y: 20, pinned: true }], [unrelated, { x: 30, y: 40, pinned: true }]]));
      const before = sessionStorage.getItem(journal);
      const replacement = new Map([[owner, { x: 20, y: 20, pinned: true }]]);
      const commit = await state.commitPositions(replacement, () => true);
      state.publishPositions(replacement, false);
      return { before, commit, after: sessionStorage.getItem(journal) };
    } finally { state.dispose(); }
  }, { path, owner: OWNER, unrelated: NEW });
  expect(beforeReload.before).toContain(`"${OWNER}",{"x":10`);
  expect(beforeReload.commit).toEqual({ status: 'committed', revision: 1 });
  expect(beforeReload.after).toBeNull();
  await page.reload();
  const reloaded = await page.evaluate(async path => {
    const { RememberedViewState } = await import(path) as typeof ViewState;
    const state = new RememberedViewState();
    await state.read(new AbortController().signal);
    try { return Object.fromEntries(state.snapshot().cards); }
    finally { state.dispose(); }
  }, path);
  expect(reloaded).toEqual({ [OWNER]: { x: 20, y: 20, pinned: true }, [NEW]: { x: 30, y: 40, pinned: true } });
});

test('P5 rollback group quota preserves cards, the prior Undo and the session snapshot until a successful retry', async ({ page }) => {

  const names = Array.from({ length: 257 }, (_, i) => `Node${i.toString().padStart(3, '0')}`);
  await navigate(page, 'p5-rollback-large');
  await page.evaluate(({ key, names }) => {
    const cards = names.map((name, i) => {
      const id = 'n-' + [...JSON.stringify(['node', `simple:${name.toLowerCase()}`])].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
      return [id, i % 16 * 275, Math.floor(i / 16) * 170, false];
    });
    sessionStorage.setItem(key, JSON.stringify({ version: 1, cards, camera: { cx: 2170, cy: 1425, scale: 0.16 } }));
  }, { key: LEGACY_KEY, names });
  await auditRollbackStorage(page);
  await page.route(/\/REST(?:\/|$)/u, async route => {
    const pathname = new URL(route.request().url()).pathname;
    await route.fulfill({ json: pathname === '/REST' ? { nodes: Object.fromEntries(names.map(name => [name, {}])) }
      : pathname === '/REST/nodeURLs' ? [] : {} });
  });
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=off&previewMs=0`);
  await expect.poll(async () => (await scene(page)).cards.length).toBe(names.length);
  await page.getByRole('button', { name: 'Show all discovered nodes' }).waitFor({ state: 'hidden' });
  const top = await physicalCardPoint(page, 'Node000');
  const read = () => page.evaluate(key => sessionStorage.getItem(key), LEGACY_KEY);
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 }); await page.mouse.up();
  };
  const failNextSave = () => page.evaluate(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, item: string, value: string) {
      if (item === key) {
        Storage.prototype.setItem = original;
        throw new DOMException('Injected session quota', 'QuotaExceededError');
      }
      return original.call(this, item, value);
    };
  }, LEGACY_KEY);
  await failNextSave();
  await drag(top.x, top.y, 10, 4);
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 1 node · Undo');
  const saveWarning = page.locator('[data-session-save-warning]');
  await expect(saveWarning).toBeVisible();
  const prior = await read();
  const positions = async () => (await scene(page)).cards.map(({ id, x, y }) => ({ id, x, y }));
  const before = await positions();
  await page.getByRole('button', { name: 'Select tool' }).click();
  const topNow = await physicalCardPoint(page, 'Node000');
  const right = await physicalCardPoint(page, 'Node015');
  const bottom = await physicalCardPoint(page, 'Node256');
  await drag(topNow.x - 40, topNow.y - 20, right.x + 48 - (topNow.x - 40), bottom.y + 30 - (topNow.y - 20));
  await expect(page.locator('[data-selection-status]')).toHaveText('257 nodes selected');
  await failNextSave();
  const point = await physicalCardPoint(page, 'Node000');
  await drag(point.x, point.y, 28, 18);
  await expect(page.locator('[data-topology-arrange-status]')).toContainText('quota');
  expect(await positions()).toEqual(before);
  expect(await read()).toEqual(prior);
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 1 node · Undo');
  await expect(page.locator('[data-selection-status]')).toHaveText('257 nodes selected');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('[data-topology-layout-status]')).toHaveText('Layout saved.');
  await expect(saveWarning).toBeHidden();
  const saved = JSON.parse((await read())!) as { cards: [string, number, number, boolean][] };
  expect(saved.cards.sort()).toEqual((await scene(page)).cards.map(card => [card.id, card.x, card.y, true]).sort());
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 257 nodes · Undo');
  expect(await page.evaluate(() => window.rollbackIdbAudit)).toEqual([]);
});

test('P5 a physical 257-card drop waits for durable save rather than writing a partial journal', async ({ page, context }) => {

  await navigate(page, 'p5-group');
  const positions = await page.evaluate(async path => {
    const store = window.rememberedFixture.store(path);
    await store.read();
    const cards = new Map(Array.from({ length: 257 }, (_, i) => {
      const name = `Node${i.toString().padStart(3, '0')}`;
      const key = `simple:${name.toLowerCase()}`;
      return [key, { key, name, lastSeenAt: Date.now() }];
    }));
    const positions = new Map([...cards.keys()].map((key, i) => [key, { x: i % 16 * 275, y: Math.floor(i / 16) * 170, pinned: false }]));
    await store.commit(0, { cards, positions, camera: { cx: 2170, cy: 1425, scale: 0.16 } });
    return [...positions];
  }, TOPOLOGY);
  (await wireFixture(page, { failInventory: true })).unlock();
  await page.goto(`${origin}${TOPOLOGY}?source=local&rememberedMap=on`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('257 last-known cards');
  const before = (await scene(page)).cards;
  await auditLayoutInteraction(page);
  const gate = await holdLayoutTransaction(page);
  const reader = await context.newPage();
  await navigate(reader, 'p5-group-observer');
  const read = () => reader.evaluate(async path => {
    const { revision, layout } = await window.rememberedFixture.store(path).read();
    return { revision, cards: [...layout?.cards ?? []] };
  }, TOPOLOGY);
  expect(await read()).toEqual({ revision: 1, cards: positions });
  await page.bringToFront();
  const top = await physicalCardPoint(page, 'Node000');
  const right = await physicalCardPoint(page, 'Node015');
  const bottom = await physicalCardPoint(page, 'Node256');
  await page.getByRole('button', { name: 'Select tool' }).click();
  await page.mouse.move(top.x - 24, top.y - 12); await page.mouse.down();
  await page.mouse.move(right.x + 48, bottom.y + 30, { steps: 5 }); await page.mouse.up();
  await expect(page.locator('[data-selection-status]')).toHaveText('257 nodes selected');
  await page.mouse.move(top.x, top.y); await page.mouse.down();
  await page.mouse.move(top.x + 28, top.y + 18, { steps: 4 }); await page.mouse.up();
  try {
    await expect.poll(gate.started).toBe(true);
    await expect(page.locator('[data-topology-layout-saving]')).toHaveText('Saving layout…');
    expect((await scene(page)).cards).toEqual(before);
    expect(await page.evaluate(key => sessionStorage.getItem(key), journalKey)).toBeNull();
  } finally { await gate.release(); }
  await expect(page.locator('[data-topology-layout-status]')).toHaveText('Layout saved.');
  const after = await read();
  expect(after.revision).toBe(2);
  expect(after.cards.filter(([, card]) => card.pinned)).toHaveLength(257);
  expect((await scene(page)).cards).not.toEqual(before);
  await expect(page.locator('.canvas-stage')).toBeFocused();
  expect(await page.evaluate(() => window.layoutDialogAudit)).toEqual([]);
  await reader.close();
});

test('portable IDB merge rolls back when guard becomes stale after metadata write succeeds', async ({ page }) => {
  await navigate(page, 'merge-final-guard');
  const values = await page.evaluate(async () => {
    const store = window.rememberedFixture.store(location.pathname);
    const key = 'simple:node';
    const initial = { x: 20, y: 30, pinned: false };
    const edited = { x: 40, y: 50, pinned: true };
    const sizes = new Map([[key, { mode: 'expand' as const }]]);
    const file = { cards: new Map([[key, edited]]), sizes };
    const { revision } = await store.read();
    await store.mergeLayout(revision!, { cards: new Map([[key, initial]]) });
    let current = true;
    let didWrite = false;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      const req = put.call(this, value, key);
      if (Array.isArray(key) && key[1] === 'meta') req.addEventListener('success', () => {
        didWrite = true;
        queueMicrotask(() => { current = false; });
      });
      return req;
    };
    const stale = await store.mergeLayout(revision! + 1, file, { check: () => current }).finally(() => { IDBObjectStore.prototype.put = put; });
    const snapshot = async () => {
      const { layout, revision } = await window.rememberedFixture.store(location.pathname).read();
      return { revision, position: layout?.cards.get(key), size: layout?.sizes?.get(key) };
    };
    const unchanged = await snapshot();
    const retry = await store.mergeLayout(revision! + 1, file, { check: () => true });
    return { didWrite, stale, unchanged, retry, after: await snapshot() };
  });
  expect(values).toEqual({ didWrite: true, stale: { status: 'obsolete' }, unchanged: { revision: 1, position: { x: 20, y: 30, pinned: false } },
    retry: { status: 'committed', revision: 2 }, after: { revision: 2, position: { x: 40, y: 50, pinned: true }, size: { mode: 'expand' } } });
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
    const view = '/src/experiments/konva-canvas/remembered-view-state.ts';
    const result = await page.evaluate(async ({ view, barrier }) => {
      const { RememberedViewState } = await import(view) as typeof ViewState;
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
        // Reject the first position write at the browser storage boundary.
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
          if (Array.isArray(key) && key[1] === 'layout' && key[2] === a) {
            IDBObjectStore.prototype.put = put;
            throw new DOMException('Background layout quota', 'QuotaExceededError');
          }
          return put.call(this, value, key);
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
    }, { view, barrier });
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
    }, view);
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

test('v2 storage ignores old session layouts and survives a browser process restart', async () => {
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
      const store = window.rememberedFixture.store(location.pathname);
      const result = await store.read();
      await store.commitLayout(0, { positions: new Map([['simple:alpha', { x: 60, y: -3, pinned: true }]]),
        sizes: new Map([['simple:alpha', { mode: 'expand' }]]) });
      return { revision: result.revision, pin: result.layout?.cards.get('simple:alpha'), cards: result.observations?.cards.length,
        originalUntouched: sessionStorage.getItem(key) === raw };
    });
    expect(initial).toEqual({ revision: 0, pin: undefined, cards: 0, originalUntouched: true });
  } finally { await browser.close(); }
  const restarted = await chromium.launchPersistentContext(profile);
  try {
    const page = restarted.pages()[0]!;
    await navigate(page, 'restart');
    expect(await page.evaluate(async () => {
      const result = await window.rememberedFixture.store(location.pathname).read();
      return [result.revision, result.layout?.cards.get('simple:alpha')?.x, result.layout?.sizes?.get('simple:alpha'), result.observations?.cards.length, result.warnings];
    })).toEqual([1, 60, { mode: 'expand' }, 0, []]);
  } finally { await restarted.close(); }
});

for (const sameTab of [true, false]) test(`v2 journal reload ${sameTab ? 'recovers newer Undo after its own commit' : 'rejects another tab CAS receipt'}`, async ({ page, context }) => {
  const peer = await context.newPage();
  await navigate(page);
  await navigate(peer);
  const receipt = '1'.repeat(32), otherReceipt = '2'.repeat(32);
  const routeId = JSON.stringify(['binding', 'simple:alpha', 'action', 'simple:alias']);
  const stored = await (sameTab ? page : peer).evaluate(async ({ receipt, routeId }) => {
    const view = window.rememberedFixture.store(location.pathname);
    await view.read();
    const source = { side: 'right' as const, point: { x: 12, y: 5 } }, target = { side: 'left' as const, point: { x: 132, y: 5 } };
    const geometry = { version: 1 as const, family: 'corridor' as const, source, target, sourceLead: { x: 24, y: 5 }, targetLead: { x: 120, y: 5 }, bends: [] };
    return view.commitLayout(0, { positions: new Map([['simple:alpha', { x: 30, y: 5, pinned: true }]]),
      routes: new Map([[routeId, { ownerKey: 'simple:alpha', kind: 'action', aliasKey: 'simple:alias', targetKey: 'simple:beta', endpointKey: 'simple:end', geometry }]]),
      sizes: new Map([['simple:alpha', { mode: 'expand' }]]) }, { receipt, check: () => true });
  }, { receipt: sameTab ? receipt : otherReceipt, routeId });
  expect(stored).toEqual({ status: 'committed', revision: 1 });
  await page.evaluate(async ({ receipt, routeId }) => {
    const name = '/src/experiments/konva-canvas/remembered-edit-journal.ts';
    const { RememberedEditJournal } = await import(name) as typeof Journal;
    const journal = new RememberedEditJournal();
    return journal.checkpointDelta(0, { positions: new Map([['simple:alpha', { x: 10, y: 5, pinned: false }]]), routes: new Map([[routeId, null]]),
      sizes: new Map([['simple:alpha', { mode: 'expand' }]]) }, { receipt, consumed: { sizes: new Map([['simple:alpha', { mode: 'expand' }]]) } });
  }, { receipt, routeId });
  await page.reload();
  const recovered = await page.evaluate(async ({ routeId }) => {
    const name = '/src/experiments/konva-canvas/remembered-view-state.ts';
    const { RememberedViewState } = await import(name) as typeof ViewState;
    const state = new RememberedViewState();
    await state.read(new AbortController().signal);
    const snapshot = state.snapshot();
    state.dispose();
    return [snapshot.cards.get('simple:alpha')?.x, snapshot.routes?.has(routeId) ?? false, snapshot.sizes?.get('simple:alpha')?.mode];
  }, { routeId });
  expect(recovered).toEqual(sameTab ? [10, false, 'expand'] : [30, true, 'expand']);
});

test('v2 actual in-flight journal retains the later combined edit across the commit/ack window', async ({ page }) => {
  await navigate(page);
  const gate = await holdLayoutTransaction(page);
  const path = '/src/experiments/konva-canvas/remembered-view-state.ts';
  const state = await page.evaluateHandle(async (path) => {
    const { RememberedViewState } = await import(path) as typeof ViewState;
    const state = new RememberedViewState();
    await state.read(new AbortController().signal);
    const ownerKey = 'simple:alpha', targetKey = 'simple:beta';
    const id = JSON.stringify(['binding', ownerKey, 'action', 'simple:alias']);
    const source = { side: 'right' as const, point: { x: 12, y: 5 } }, target = { side: 'left' as const, point: { x: 132, y: 5 } };
    const geometry = { version: 1 as const, family: 'corridor' as const, source, target, sourceLead: { x: 24, y: 5 }, targetLead: { x: 120, y: 5 }, bends: [] };
    if (!state.operatorLayoutSettled({ positions: new Map([[ownerKey, { x: 40, y: 0, pinned: true }]]),
      routes: new Map([[id, { ownerKey, targetKey, kind: 'action', aliasKey: 'simple:alias', endpointKey: 'simple:end', geometry }]]),
      sizes: new Map([[ownerKey, { mode: 'expand' }]]) })) throw new Error('Expected a journalable edit');
    state.flush();
    return state;
  }, path);
  await expect.poll(gate.started).toBe(true);
  const journal = await state.evaluate(state => {
    const key = 'simple:alpha', id = JSON.stringify(['binding', key, 'action', 'simple:alias']);
    if (!state.operatorLayoutSettled({ positions: new Map([[key, { x: 5, y: 0, pinned: false }]]), routes: new Map([[id, null]]) })) {
      throw new Error('Expected a journalable Undo');
    }
    const storageKey = `nodel.topology-canvas.pending-edits.v2:${location.pathname}`;
    return { storageKey, raw: sessionStorage.getItem(storageKey) };
  });
  expect(journal.raw).toContain('"after"');
  await gate.release();
  await expect.poll(gate.finished).toBe('complete');
  await state.evaluate((state, { storageKey, raw }) => {
    state.dispose();
    // Recreate process loss after terminal IDB commit, before JS acknowledged it.
    sessionStorage.setItem(storageKey, raw!);
  }, journal);
  await page.reload();
  const result = await page.evaluate(async path => {
    const { RememberedViewState } = await import(path) as typeof ViewState;
    const state = new RememberedViewState();
    await state.read(new AbortController().signal);
    const snapshot = state.snapshot();
    state.dispose();
    return [snapshot.cards.get('simple:alpha')?.x, snapshot.routes?.size ?? 0, snapshot.sizes?.get('simple:alpha')?.mode];
  }, path);
  expect(result).toEqual([5, 0, 'expand']);
});

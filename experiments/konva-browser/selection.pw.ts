import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sceneCanvasCount } from './scene-acceptance';
import type { KonvaWindow } from './scene-acceptance';
import type { Layer } from 'konva/lib/Layer.js';

declare const window: KonvaWindow;

const receiver = 'Receiver';
const longPrefix = 'A structured endpoint label for the shared receiver — command channel ';
const aliases = Array.from({ length: 100 }, (_, index) => `${longPrefix}${String(index + 1).padStart(3, '0')}`);
const traceDraws = { wires: { scene: 1, hit: 0 }, 'trace-ink': { scene: 1, hit: 0 }, cards: { scene: 1, hit: 0 } };

async function clickFanBranch(page: Page, point: { x: number; y: number }, visibleAliases: string[] = [], allowExactBinding = false) {
  await page.mouse.click(point.x, point.y);
  const status = page.locator('.canvas-failure');
  const chooser = page.locator('#topology-binding-chooser');
  await expect.poll(async () => await chooser.isVisible() || (await status.textContent())?.includes('Action call selected: Publisher')).toBe(true);
  if (await chooser.isVisible()) {
    const rows = chooser.getByRole('list').getByRole('button');
    if (allowExactBinding && await rows.count() === 0) {
      await expect(chooser.getByRole('heading', { name: 'Binding details' })).toBeVisible();
      const selected = /Action call selected: Publisher, (.*?) to Receiver, Accept/.exec((await status.textContent()) ?? '');
      expect(aliases).toContain(selected?.[1]);
      await expect(chooser.locator('.canvas-binding-alias')).toContainText(selected?.[1] ?? '');
      return;
    }
    expect(await rows.count()).toBeGreaterThan(1);
    const next = chooser.getByRole('button', { name: 'Next page' });
    const firstHidden = async () => rows.evaluateAll((items, visible) => items.findIndex(item => {
      const alias = item.querySelector('.canvas-binding-row-title')?.textContent?.trim();
      return alias !== undefined && !visible.includes(alias);
    }), visibleAliases);
    let index = visibleAliases.length ? await firstHidden() : 0;
    while (index < 0 && await next.isEnabled()) {
      await next.click();
      index = await firstHidden();
    }
    expect(index, 'The physically clicked overlap includes a hidden alias').toBeGreaterThanOrEqual(0);
    const row = rows.nth(index);
    const alias = await row.locator('.canvas-binding-row-title').textContent();
    await row.click();
    await expect(chooser).toBeVisible();
    await expect(chooser.getByRole('heading', { name: 'Binding details' })).toBeVisible();
    await expect(chooser.locator('.canvas-binding-alias')).toContainText(alias?.trim() ?? '');
    await expect(status).toContainText(`Action call selected: Publisher, ${alias?.trim()} to Receiver, Accept`);
  }
  await expect(status).toContainText('Action call selected: Publisher');
}

async function openThemeControl(page: Page) {
  const selector = page.getByRole('combobox', { name: 'Theme' });
  if (!await selector.isVisible()) await page.getByRole('button', { name: 'View', exact: true }).click();
  return selector;
}

async function selectTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const selector = await openThemeControl(page);
  await selector.selectOption(theme);
  await page.keyboard.press('Escape');
}

async function waitForRoutes(page: Page): Promise<void> {
  const canvas = page.locator('.canvas-stage');
  if (await canvas.getAttribute('data-route-ready') !== null) await expect(canvas).toHaveAttribute('data-route-ready', 'true');
  await frame(page);
}

async function installFanout(page: Page, rollback = false, singleEvent = false, overlapFixture = false): Promise<string[]> {
  const requests: string[] = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(process.env.KONVA_EXPERIMENT_URL!).origin) {
      await route.abort('blockedbyclient');
      throw new Error(`Unexpected external request ${url.href}`);
    }
    if (url.pathname === '/REST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nodes: { Publisher: {}, [receiver]: {} } }) });
      return;
    }
    const match = /^\/nodes\/(Publisher|Receiver)\/REST\/remote$/.exec(url.pathname);
    if (match) {
      requests.push(url.pathname);
      const bindings = singleEvent
        ? { events: match[1] === receiver ? { Subscribe: { node: 'Publisher', event: 'Broadcast' } } : {} }
        : match[1] === 'Publisher'
        ? { actions: Object.fromEntries(overlapFixture
          ? [['0 Prior single', { node: receiver, action: 'Separate' }], ...aliases.slice(0, 20).map(alias => [alias, { node: receiver, action: 'Accept' }])]
          : aliases.map(alias => [alias, { node: receiver, action: 'Accept' }])) }
        : { actions: {} };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bindings) });
      return;
    }
    if (/^\/nodes\/(Publisher|Receiver)\/REST\/remote\/schema$/.test(url.pathname) && route.request().method() === 'GET') {
      requests.push(url.pathname);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    if (/^\/nodes\/(Publisher|Receiver)\/REST\/remoteEvents$/.test(url.pathname) && route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    if (url.pathname === '/REST/nodeURLs' || url.pathname === '/REST/nodeURLsForNode') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }
    if (/\/REST(?:\/|$)/i.test(url.pathname)) {
      await route.abort('blockedbyclient');
      throw new Error(`Unexpected API access ${route.request().method()} ${url.pathname}`);
    }
    await route.continue();
  });
  await page.goto(`/topology-canvas.html?source=local${rollback ? '&rememberedMap=off' : ''}`);
  await expect(page.locator('[data-fixture-summary]')).toContainText('2 nodes');
  await expect(page.locator('.canvas-stage canvas')).toHaveCount(sceneCanvasCount);
  await expect.poll(() => requests.filter(path => path.endsWith('/REST/remote')).length).toBe(2);
  expect(requests.sort()).toEqual([
    '/nodes/Publisher/REST/remote', '/nodes/Receiver/REST/remote',
    `/nodes/${singleEvent ? receiver : 'Publisher'}/REST/remote/schema`
  ].sort());
  await page.waitForFunction(wireCount => {
    const stage = window.Konva?.stages[0];
    return stage && stage.width() > 1 && stage.find('.topology-wire').length === wireCount;
  }, singleEvent ? 1 : overlapFixture ? 21 : 100);
  await waitForRoutes(page);
  return requests;
}

async function frame(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function sceneState(page: Page) {
  return page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages?: any[] } }).Konva?.stages?.[0];
    if (!stage) throw new Error('Konva stage unavailable');
    const state = window as Window & { __shapeIdentities?: WeakMap<object, number>; __shapeIdentityNext?: number };
    state.__shapeIdentities ??= new WeakMap();
    state.__shapeIdentityNext ??= 0;
    const identity = (shape: object) => {
      let id = state.__shapeIdentities!.get(shape);
      if (id === undefined) { id = ++state.__shapeIdentityNext!; state.__shapeIdentities!.set(shape, id); }
      return id;
    };
    const cards = stage.find('.topology-card');
    const wires = stage.find('.topology-wire');
    const sockets = cards.flatMap((card: any) => card.find('Circle').filter((shape: any) => shape.name().startsWith('socket-')));
    return {
      cardCount: cards.length,
      wireCount: wires.length,
      socketCount: sockets.length,
      cards: cards.map((shape: any) => [shape.id(), identity(shape)]),
      wires: wires.map((shape: any) => [shape.id(), identity(shape)]),
      sockets: sockets.map((shape: any) => [shape.name(), identity(shape)]),
      positions: cards.map((shape: any) => [shape.id(), shape.x(), shape.y()])
    };
  });
}

async function socketPoint(page: Page, title: string, portLabel: string) {
  await page.waitForFunction(({ title, portLabel }) => {
    const stage = (window as Window & { Konva?: { stages?: any[] } }).Konva?.stages?.[0];
    const card = stage?.find('.topology-card').find((item: any) => item.find('Text').some((text: any) => text.text() === title));
    const label = card?.find('Text').find((text: any) => text.text() === portLabel);
    return Boolean(label && card?.find('Circle').some((shape: any) => shape.name().startsWith('socket-') && Math.abs(shape.y() - label.y() - 7) < 0.1));
  }, { title, portLabel });
  return page.evaluate(({ title, portLabel }) => {
    const stage = (window as Window & { Konva?: { stages?: any[] } }).Konva?.stages?.[0];
    const card = stage?.find('.topology-card').find((item: any) => item.find('Text').some((text: any) => text.text() === title));
    const label = card?.find('Text').find((text: any) => text.text() === portLabel);
    const socket = card?.find('Circle').find((shape: any) => shape.name().startsWith('socket-') && Math.abs(shape.y() - label?.y() - 7) < 0.1);
    if (!stage || !label || !socket) throw new Error(`Could not locate ${title}/${portLabel} socket`);
    const point = socket.getAbsolutePosition(stage);
    const rect = stage.getContent().getBoundingClientRect();
    return { x: rect.left + stage.x() + point.x * stage.scaleX(), y: rect.top + stage.y() + point.y * stage.scaleY(), id: socket.name(), cardId: card.id() };
  }, { title, portLabel });
}

async function fanPrimitivePoint(page: Page, hiddenOnly = false) {
  return page.evaluate((onlyHidden) => {
    const stage = window.Konva!.stages[0]!;
    const content = stage.getContent();
    const rect = content.getBoundingClientRect();
    const shown = new Set(stage.find('Circle').filter(socket => socket.name().startsWith('socket-') && socket.isVisible())
      .map(socket => socket.getAttr('accessibleDescription')));
    for (const wire of stage.find('.topology-wire')) {
      if (onlyHidden && shown.has(wire.getAttr('bindingAlias'))) continue;
      const points: Array<{ x: number; y: number }> = [];
      let start: { x: number; y: number } | undefined;
      const context = {
        beginPath() {},
        moveTo(x: number, y: number) { start = { x, y }; points.push(start); },
        bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
          if (!start) return;
          for (const t of [.35, .5, .65]) {
            const u = 1 - t;
            points.push({ x: u ** 3 * start.x + 3 * u ** 2 * t * x1 + 3 * u * t ** 2 * x2 + t ** 3 * x,
              y: u ** 3 * start.y + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * y });
          }
          start = { x, y };
        },
        lineTo(x: number, y: number) { start = { x, y }; points.push(start); },
        closePath() {}, strokeShape() {}, fillShape() {}
      };
      wire.getHitFunc().call(wire, context, wire);
      for (const point of points) {
        const absolute = stage.getAbsoluteTransform().point(point);
        if (stage.getIntersection(absolute)?.id() !== wire.id()) continue;
        return { x: rect.left + absolute.x, y: rect.top + absolute.y, id: wire.id() };
      }
    }
    throw new Error(onlyHidden ? 'No exposed direct wire for a hidden endpoint' : 'No directly hittable wire found');
  }, hiddenOnly);
}

const traceInkPixels = (page: Page) => page.evaluate(() => {
  const canvas = window.Konva!.stages[0]!.findOne<Layer>('.trace-ink')!.getNativeCanvasElement();
  const pixels = new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
  return pixels.reduce((count, pixel) => count + Number(pixel >>> 24 > 0), 0);
});

async function snapshot(page: Page, name: string) {
  const directory = resolve(process.env.KONVA_LOCAL_EVIDENCE_DIR ?? 'artifacts/konva-local', 'selection');
  await mkdir(directory, { recursive: true });
  await frame(page);
  return page.screenshot({ path: resolve(directory, `${name}.png`), animations: 'disabled' });
}

test('synthetic Konva wire events cannot spoof physical selection', async ({ page }) => {
  await installFanout(page);
  const selected = page.locator('.canvas-failure');
  await page.evaluate(() => {
    const stage = window.Konva?.stages[0];
    const wire = stage?.find('.topology-wire')[0];
    if (!wire) throw new Error('Fixture wire unavailable');
    // Konva integrations may synthesize an event payload containing only the
    // button; it is not a DOM Event and therefore has no `type` property.
    wire.fire('click', { evt: { button: 0 }, target: wire }, true);
  });
  await expect(selected).not.toContainText('Action call selected: Publisher');
});

test('trusted socket groups, exact wire narrowing, chooser structure, and stable shape identity', async ({ page }) => {
  const requests = await installFanout(page);
  await page.locator('.canvas-stage').focus();
  const initial = await sceneState(page);
  expect(initial.cardCount).toBe(2);
  expect(initial.wireCount).toBe(100);
  expect(initial.socketCount).toBeGreaterThan(0);

  const unselectedPixels = await snapshot(page, 'light-unselected');
  await selectTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await snapshot(page, 'dark-unselected');
  await selectTheme(page, 'light');

  const sharedSocket = await socketPoint(page, 'Receiver', 'Accept');
  await page.evaluate(() => {
    const state = window as Window & { __selectionDraws?: number; Konva?: { stages?: any[] } };
    state.__selectionDraws = 0;
    for (const layer of state.Konva?.stages?.[0]?.getLayers() ?? []) layer.on('draw.selectionEvidence', () => { state.__selectionDraws = (state.__selectionDraws ?? 0) + 1; });
  });
  await page.mouse.click(sharedSocket.x, sharedSocket.y);
  await frame(page);
  const drawsAfterClick = await page.evaluate(() => (window as Window & { __selectionDraws?: number }).__selectionDraws ?? 0);
  expect(drawsAfterClick).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const drawsAtIdle = await page.evaluate(() => (window as Window & { __selectionDraws?: number }).__selectionDraws ?? 0);
  expect(drawsAtIdle).toBe(drawsAfterClick);
  const grouped = await page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages?: any[] } }).Konva?.stages?.[0];
    const group = stage?.find('.topology-card').find((card: any) => card.find('Text').some((text: any) => text.text() === 'Receiver'));
    return { description: document.querySelector('.canvas-failure')?.textContent ?? '', sockets: group?.find('Circle').filter((socket: any) => socket.name().startsWith('socket-')).map((socket: any) => ({ id: socket.name(), connectionSelected: socket.getAttr('connectionSelected') })) ?? [] };
  });
  expect(await traceInkPixels(page)).toBeGreaterThan(0);
  expect(grouped.description).toContain('100 action connections selected');
  expect(grouped.sockets.filter((socket: { connectionSelected: boolean }) => socket.connectionSelected)).toHaveLength(1);
  const selectedSocketPixels = await snapshot(page, 'light-socket-selected');
  expect(selectedSocketPixels.equals(unselectedPixels)).toBe(false);
  await selectTheme(page, 'dark');
  await snapshot(page, 'dark-socket-selected');
  await selectTheme(page, 'light');

  await page.locator('.canvas-stage').press('Escape');
  await frame(page);
  const target = await fanPrimitivePoint(page, false);
  await page.mouse.click(target.x, target.y);
  await frame(page);
  const exactPanel = page.locator('#topology-binding-chooser');
  if (await exactPanel.getByRole('heading', { name: 'Choose binding' }).isVisible()) {
    await exactPanel.getByRole('list').getByRole('button').first().click();
  }
  await expect(exactPanel.getByRole('heading', { name: 'Binding details' })).toBeVisible();
  expect((await sceneState(page)).wireCount).toBe(100);
  expect(await traceInkPixels(page)).toBeGreaterThan(0);
  const status = page.locator('.canvas-failure');
  await expect(status).toContainText('Action call selected: Publisher');
  await expect(status).toContainText('to Receiver, Accept');
  await snapshot(page, 'light-wire-selected');
  await selectTheme(page, 'dark');
  await snapshot(page, 'dark-wire-selected');
  await selectTheme(page, 'light');

  const focus = page.locator('.canvas-stage');
  await focus.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('p');
  const dialog = page.locator('#topology-binding-chooser');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Bindings' })).toBeVisible();
  await expect(dialog.getByRole('list').getByRole('button')).toHaveCount(8);
  const longRow = dialog.getByRole('list').getByRole('button').first();
  await expect(longRow).toContainText('Action call');
  await expect(longRow.locator('.canvas-binding-row-title')).toContainText(longPrefix);
  await expect(longRow.locator('.canvas-binding-row-peer')).toContainText('Receiver');
  await expect(longRow).toHaveAttribute('aria-label', /Owner/);
  expect(await longRow.getAttribute('aria-label')).toContain(longPrefix);
  expect(await longRow.evaluate((row) => row.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await snapshot(page, 'light-structured-chooser');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(focus).toBeFocused();
  await selectTheme(page, 'dark');
  await focus.press('p');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('list').getByRole('button')).toHaveCount(8);
  await snapshot(page, 'dark-structured-chooser');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const final = await sceneState(page);
  expect(final.cardCount).toBe(initial.cardCount);
  expect(final.wireCount).toBe(initial.wireCount);
  expect(final.socketCount).toBe(initial.socketCount);
  expect(final.cards).toEqual(initial.cards);
  expect(final.wires).toEqual(initial.wires);
  expect(final.sockets).toEqual(initial.sockets);
});

test('mock touch activation, drag slop, pointer cancellation, and keyboard selection are bounded', async ({ page }) => {
  await installFanout(page);
  const target = await socketPoint(page, 'Receiver', 'Accept');
  await page.evaluate(({ x, y }) => {
    const host = document.querySelector('.canvas-stage')!;
    const point = { clientX: x, clientY: y, pointerId: 17, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true };
    host.dispatchEvent(new PointerEvent('pointerdown', point));
    window.dispatchEvent(new PointerEvent('pointerup', point));
  }, target);
  await expect.poll(() => page.locator('.canvas-failure').textContent()).toContain('100 action connections selected');

  await page.reload();
  await page.waitForFunction(() => window.Konva?.stages?.[0]?.find('.topology-wire').length === 100);
  const afterReload = await socketPoint(page, 'Receiver', 'Accept');
  const oldLabel = await page.locator('.canvas-failure').textContent();
  await page.evaluate(({ x, y }) => {
    const host = document.querySelector('.canvas-stage')!;
    const down = { clientX: x, clientY: y, pointerId: 21, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true };
    host.dispatchEvent(new PointerEvent('pointerdown', down));
    window.dispatchEvent(new PointerEvent('pointermove', { ...down, clientX: x + 18 }));
    window.dispatchEvent(new PointerEvent('pointercancel', down));
    window.dispatchEvent(new PointerEvent('pointerup', down));
  }, afterReload);
  expect(await page.locator('.canvas-failure').textContent()).toBe(oldLabel);

  await page.locator('.canvas-stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.locator('.canvas-stage').getAttribute('aria-label')).toMatch(/Publisher|Receiver/);
  await page.keyboard.press('p');
  await expect(page.locator('#topology-binding-chooser')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#topology-binding-chooser')).toBeHidden();
});

test('native touch socket drift selects without dragging; deliberate movement still drags the card', async ({ page }) => {
  await installFanout(page);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const target = await socketPoint(page, receiver, 'Accept');
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx = 0, dy = 0, origin = target) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ id: 1, x: origin.x + dx, y: origin.y + dy }]
  });
  const moved = (before: Awaited<ReturnType<typeof sceneState>>['positions'], after: typeof before) =>
    after.filter((position, index) => position[1] !== before[index]?.[1] || position[2] !== before[index]?.[2]).map(([id]) => id);
  const status = page.locator('.canvas-failure');
  const before = (await sceneState(page)).positions;

  await touch('touchStart');
  await touch('touchMove', 0, 4);
  await touch('touchEnd');
  await expect(status).toContainText('100 action connections selected');
  expect((await sceneState(page)).positions).toEqual(before);

  await page.keyboard.press('Escape');
  await touch('touchStart');
  await touch('touchMove', 24, 16);
  await touch('touchEnd');
  const dragged = (await sceneState(page)).positions;
  expect(moved(before, dragged)).toEqual([target.cardId]);
  await expect(status).not.toContainText('100 action connections selected');
  await waitForRoutes(page);
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();

  const movedCard = (await sceneInteractionPoints(page)).cards.find(card => card.id === target.cardId)!;
  const body = movedCard.body;
  await touch('touchStart', 0, 0, body);
  await touch('touchMove', 24, 16, body);
  await touch('touchEnd');
  expect(moved(dragged, (await sceneState(page)).positions)).toEqual([target.cardId]);
});

test('native mouse socket drift and drag honor slop, and exact wires name hidden endpoints', async ({ page }) => {
  await installFanout(page);
  const target = await socketPoint(page, receiver, 'Accept');
  const before = (await sceneState(page)).positions;
  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y + 4);
  await page.mouse.up();
  const status = page.locator('.canvas-failure');
  await expect(status).toContainText('100 action connections selected');
  expect((await sceneState(page)).positions).toEqual(before);

  await page.keyboard.press('Escape');
  await frame(page);
  const wire = await fanPrimitivePoint(page, true);
  const visibleNames = await page.evaluate(() => window.Konva!.stages[0]!.find('Circle').filter(socket => socket.name().startsWith('socket-')).map(socket => socket.getAttr('accessibleDescription')));
  // An overflow branch can be coincident with another binding. The first
  // click must expose the candidates rather than implicitly select one.
  await clickFanBranch(page, wire, visibleNames, true);
  const match = /Action call selected: Publisher, (.*?) to Receiver, Accept/.exec((await status.textContent()) ?? '');
  expect(aliases).toContain(match?.[1]);
  expect(visibleNames).not.toContain(match?.[1]);

  await page.keyboard.press('Escape');
  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  await page.mouse.move(target.x + 24, target.y + 16);
  await page.mouse.up();
  expect((await sceneState(page)).positions).not.toEqual(before);
  await expect(status).not.toContainText('100 action connections selected');
});

test('touch users can open existing details on a card with bindings and no overflow', async ({ page }) => {
  await installFanout(page);
  const target = await socketPoint(page, receiver, 'Accept');
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x + 28, y: target.y }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const dialog = page.locator('#topology-binding-chooser');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Bindings' })).toBeVisible();
  await expect(dialog.getByRole('list').getByRole('button')).toHaveCount(8);
});

test('stationary native mouse and touch socket taps repaint without hit rebuilds, then remain idle', async ({ page }, testInfo) => {
  await installFanout(page);
  const target = await socketPoint(page, receiver, 'Accept');
  const status = page.locator('.canvas-failure');
  const client = await page.context().newCDPSession(page);
  const monitor = await page.evaluateHandle(() => {
    const counts: Record<string, { scene: number; hit: number }> = {};
    let timing: { down?: number; up?: number; scene?: number; afterPaint?: number } = {};
    for (const name of ['pointerdown', 'pointerup'] as const) window.addEventListener(name, (evt) => {
      if (evt.isTrusted) timing[name === 'pointerdown' ? 'down' : 'up'] = evt.timeStamp;
    }, true);
    for (const layer of window.Konva!.stages[0]!.getLayers()) {
      const count = counts[layer.name()] = { scene: 0, hit: 0 };
      const originalHit = layer.drawHit;
      layer.drawHit = function (...args: Parameters<typeof originalHit>) {
        count.hit++;
        return originalHit.apply(this, args);
      };
      layer.on('draw.socketTiming', () => {
        count.scene++;
        if (timing.up === undefined || timing.scene !== undefined || !counts['trace-ink']?.scene || !counts.cards?.scene) return;
        const sample = timing;
        sample.scene = performance.now();
        // Next animation-frame callback follows the rendering opportunity that
        // submitted these canvas draws. It is not a hardware scanout timestamp.
        requestAnimationFrame(() => { sample.afterPaint = performance.now(); });
      });
    }
    return (reset = false) => {
      if (reset) {
        timing = {};
        Object.values(counts).forEach(count => { count.scene = count.hit = 0; });
      }
      return { counts, timing };
    };
  });
  const samples = [];
  for (const pointer of ['mouse', 'touch'] as const) {
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: pointer === 'touch' });
    if (pointer === 'mouse') await page.mouse.move(target.x, target.y);
    for (let sample = 0; sample < 5; sample++) {
      await page.keyboard.press('Escape');
      await frame(page);
      const before = (await sceneState(page)).positions;
      await monitor.evaluate(read => read(true));
      if (pointer === 'touch') {
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else await page.mouse.click(target.x, target.y);
      await expect(status).toHaveText('Accept, 100 action connections selected.');
      await frame(page);
      const { counts, timing } = await monitor.evaluate(read => read());
      expect(counts).toEqual(traceDraws);
      expect(timing).toMatchObject({ down: expect.any(Number), up: expect.any(Number), scene: expect.any(Number), afterPaint: expect.any(Number) });
      expect((await sceneState(page)).positions).toEqual(before);
      samples.push({ pointer, downToAfterPaintMs: timing.afterPaint! - timing.down!, releaseToAfterPaintMs: timing.afterPaint! - timing.up!, releaseToSceneMs: timing.scene! - timing.up! });
      if (sample === 4) {
        await page.waitForTimeout(250);
        expect((await monitor.evaluate(read => read())).counts).toEqual(counts);
      }
    }
  }
  const evidence = JSON.stringify(samples, null, 2);
  await testInfo.attach('100-wire native input-to-paint samples', { body: evidence, contentType: 'application/json' });
  console.log(evidence);
});

test('incident socket updates are distinct from scene repaint and do not rebuild native hit layers', async ({ page }) => {
  await installFanout(page);
  const diagram = page.locator('.canvas-stage');
  await diagram.focus();
  if (!(await diagram.getAttribute('aria-label'))?.startsWith('Receiver.')) await page.keyboard.press('ArrowRight');
  await page.keyboard.press(']');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Accept\./);
  await frame(page);

  const measure = await page.evaluateHandle(() => {
    const stage = window.Konva!.stages[0]!;
    const counts: Record<string, { scene: number; hit: number }> = {};
    const changed = new Set<object>();
    let writes = 0;
    for (const layer of stage.getLayers()) {
      const count = counts[layer.name()] = { scene: 0, hit: 0 };
      layer.on('draw.selectionCost', () => count.scene++);
      const original = layer.drawHit;
      layer.drawHit = function (...args: Parameters<typeof original>) {
        count.hit++;
        return original.apply(this, args);
      };
    }
    const wires = stage.find('.topology-wire');
    const sockets = stage.find('Circle').filter((socket) => /^(socket-|overflow-takeoff-)/.test(socket.name()));
    for (const shape of [...sockets, ...wires]) {
      const attrs = shape.getAttrs();
      let value: unknown = attrs.connectionSelected;
      Object.defineProperty(attrs, 'connectionSelected', { configurable: true, get: () => value, set: (next: unknown) => {
        writes++;
        changed.add(shape);
        value = next;
      } });
    }
    return () => ({ counts, updatedShapes: changed.size, writes, selected: sockets.filter(socket => socket.getAttr('connectionSelected')).length });
  });
  await page.keyboard.press('Space');
  await expect(page.locator('.canvas-failure')).toContainText('100 action connections selected');
  await frame(page);
  const selected = await measure.evaluate(read => read());
  expect(selected.selected).toBeGreaterThan(1);
  expect(selected.selected).toBeLessThan(100); // shared socket and takeoff; do not mutate one shape per binding
  expect(selected.updatedShapes).toBe(selected.selected);
  expect(selected.writes).toBe(selected.selected);
  expect(selected.counts).toEqual(traceDraws);
  await page.keyboard.press('Space');
  await frame(page);
  const repeated = await measure.evaluate(read => read());
  expect(repeated.selected).toBe(selected.selected);
  expect(repeated.updatedShapes).toBe(selected.updatedShapes);
  expect(repeated.writes).toBe(selected.writes);
  expect(Object.values(repeated.counts).every(count => count.hit === 0)).toBe(true);

  // This is a real hit-geometry change; it still takes the normal full draw.
  await page.locator('[data-view="zoom-in"]').click();
  await frame(page);
  const zoomed = await measure.evaluate(read => read());
  expect(zoomed.counts.wires.hit).toBe(1);
  expect(zoomed.counts.wires.scene).toBeGreaterThan(0);
  expect(zoomed.counts['trace-ink'].hit).toBe(1);
  expect(zoomed.counts['trace-ink'].scene).toBeGreaterThanOrEqual(2);
  // A camera draw can be followed by one card-only presentation pass.
  expect([1, 2]).toContain(zoomed.counts.cards!.hit);
  expect(zoomed.counts.cards!.scene).toBe(selected.counts.cards!.scene + zoomed.counts.cards!.hit);
  expect(zoomed.writes).toBe(selected.writes);
  await frame(page);
  expect(await measure.evaluate(read => read())).toEqual(zoomed);
});

async function sceneInteractionPoints(page: Page) {
  return page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const rect = stage.getContent().getBoundingClientRect();
    const client = (point: { x: number; y: number }) => ({ x: rect.x + point.x, y: rect.y + point.y });
    const cards = stage.find('.topology-card').map(card => {
      const body = card.findOne('Rect')!;
      const title = card.findOne('.topology-node-title-link, .topology-node-title')!;
      const start = body.getAbsolutePosition(), text = title.getAbsolutePosition();
      return {
        id: card.id(), label: String(title.getAttr('text')), title: client({ x: text.x + 10, y: text.y + 6 }),
        left: start.x, top: start.y, right: start.x + body.width() * stage.scaleX(), bottom: start.y + body.height() * stage.scaleY(),
        body: client({ x: start.x + body.width() * stage.scaleX() / 2, y: start.y + body.height() * stage.scaleY() / 2 })
      };
    });
    const low = { x: Math.max(5, Math.min(...cards.map(card => card.left)) - 15), y: Math.max(5, Math.min(...cards.map(card => card.top)) - 15) };
    const high = { x: Math.min(stage.width() - 5, Math.max(...cards.map(card => card.right)) + 15), y: Math.min(stage.height() - 5, Math.max(...cards.map(card => card.bottom)) + 15) };
    if (stage.getIntersection(low) || stage.getIntersection(high)) throw new Error('Marquee test expects blank corner hits');
    return { cards, low: client(low), high: client(high), camera: [stage.x(), stage.y(), stage.scaleX()] };
  });
}

async function moveSelectionInk(page: Page) {
  return page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const marquee = stage.findOne('.selection-marquee')!;
    return {
      ids: stage.find('.selection-outline').map(shape => shape.getParent()!.id()).sort(),
      marquee: marquee.isVisible(),
      listening: marquee.isListening(),
      camera: [stage.x(), stage.y(), stage.scaleX()]
    };
  });
}

async function membershipPixels(page: Page) {
  await frame(page);
  return page.locator('.canvas-stage canvas').last().evaluate(canvas => {
    const surface = canvas as HTMLCanvasElement;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--nodel-topology-membership').trim().split(/\s+/).map(Number);
    const { data } = surface.getContext('2d')!.getImageData(0, 0, surface.width, surface.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === color[0] && data[i + 1] === color[1] && data[i + 2] === color[2] && data[i + 3]! > 100) count++;
    return count;
  });
}

async function marqueeFillAlpha(page: Page, corner: { x: number; y: number }) {
  await frame(page);
  return page.locator('.canvas-stage canvas').last().evaluate((canvas, { x, y }) => {
    const surface = canvas as HTMLCanvasElement;
    const rect = surface.getBoundingClientRect();
    return surface.getContext('2d')!.getImageData(x - rect.left + 5, y - rect.top + 5, 1, 1).data[3];
  }, corner);
}

test('0ms real scene previews reverse boxes, settles membership, and cancels while retaining the press set', async ({ page }) => {
  await installFanout(page);
  const diagram = page.locator('.canvas-stage');
  const status = page.locator('[data-selection-status]');
  const select = page.getByRole('button', { name: 'Select tool' });
  const pan = page.getByRole('button', { name: 'Pan tool' });
  await expect(pan).toHaveAttribute('aria-pressed', 'true');
  await select.click();
  await expect(diagram).toBeFocused();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await expect(pan).toHaveAttribute('aria-pressed', 'false');
  const points = await sceneInteractionPoints(page);
  const receiverCard = points.cards.find(card => card.label === receiver)!;
  const all = points.cards.map(({ id }) => id).sort();
  await page.mouse.click(receiverCard.title.x, receiverCard.title.y);
  await expect(status).toHaveText('1 node selected');
  const socket = await socketPoint(page, receiver, 'Accept');
  await page.mouse.click(socket.x, socket.y);
  await expect(page.locator('.canvas-failure')).toContainText('100 action connections selected');
  await expect(page).toHaveURL(/topology-canvas\.html/);
  const settledPixels = await membershipPixels(page);
  expect(settledPixels).toBeGreaterThan(5);
  expect(await marqueeFillAlpha(page, points.low)).toBe(0);

  await page.mouse.move(points.high.x, points.high.y);
  await page.mouse.down();
  await page.mouse.move(points.low.x, points.low.y, { steps: 4 });
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ ids: all, marquee: true, listening: false });
  await expect(status).toHaveText('1 node selected');
  expect(await marqueeFillAlpha(page, points.low)).toBeGreaterThan(0);
  // Even Ctrl-wheel must not zoom through a live rubber band.
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Control');
  expect((await moveSelectionInk(page)).camera).toEqual(points.camera);
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ ids: [receiverCard.id], marquee: false });
  await expect(status).toHaveText('1 node selected');
  await expect(page.locator('.canvas-failure')).toContainText('100 action connections selected');

  await selectTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.down('Shift');
  await page.mouse.move(points.low.x, points.low.y);
  await page.mouse.down();
  await page.mouse.move(points.high.x, points.high.y, { steps: 3 });
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ ids: all, marquee: true });
  expect(await marqueeFillAlpha(page, points.low)).toBeGreaterThan(0);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(status).toHaveText('2 nodes selected');
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ ids: all, marquee: false });
  expect(await membershipPixels(page)).toBeGreaterThan(5);

  await page.keyboard.down('Shift');
  await page.mouse.click(receiverCard.title.x, receiverCard.title.y);
  await page.keyboard.up('Shift');
  await expect(status).toHaveText('1 node selected');
  const unchanged = (await moveSelectionInk(page)).ids;
  await page.keyboard.press('ArrowRight');
  expect((await moveSelectionInk(page)).ids).toEqual(unchanged);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+Space');
  await expect(status).toHaveText('2 nodes selected');

  const cardPositions = (await sceneState(page)).positions;
  await page.mouse.click(socket.x, socket.y);
  await expect(page.locator('.canvas-failure')).toContainText('100 action connections selected');
  expect((await moveSelectionInk(page)).ids).toEqual(all);
  expect((await sceneState(page)).positions).toEqual(cardPositions);

  await frame(page);
  const wire = await fanPrimitivePoint(page);
  await page.keyboard.down('Space');
  await page.mouse.move(wire.x, wire.y);
  await page.mouse.down();
  await page.mouse.move(wire.x + 20, wire.y + 20, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  expect((await moveSelectionInk(page))).toMatchObject({ marquee: false, ids: all, camera: points.camera });
  await expect(page.locator('.canvas-failure')).toContainText('100 action connections selected');
  await clickFanBranch(page, wire, [], true);
  expect((await moveSelectionInk(page)).ids).toEqual(all);

  // Open from the canvas, so closing returns to the canvas rather than a
  // previously focused exact inspector in an overlapping fixture layout.
  await diagram.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('p');
  await expect(page.locator('#topology-binding-chooser')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#topology-binding-chooser')).toBeHidden();
  await expect(status).toHaveText('2 nodes selected');
  await expect(diagram).toBeFocused();
  await (await openThemeControl(page)).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused();
  await expect(status).toHaveText('2 nodes selected');

  await pan.click();
  await expect(diagram).toBeFocused();
  await expect(status).toHaveText('2 nodes selected');
  // A retained multi-selection in Pan moves as one group from any member.
  await page.mouse.move(receiverCard.body.x, receiverCard.body.y);
  await page.mouse.down();
  await page.mouse.move(receiverCard.body.x + 30, receiverCard.body.y + 20, { steps: 3 });
  await page.mouse.up();
  const moved = (await sceneState(page)).positions.filter((position, index) => JSON.stringify(position) !== JSON.stringify(cardPositions[index]));
  expect(moved.map(([id]) => id).sort()).toEqual(all);
  await expect(status).toHaveText('2 nodes selected');
  await page.reload();
  await expect(pan).toHaveAttribute('aria-pressed', 'true');
  await expect(status).not.toHaveText('2 nodes selected');
});

test('0ms rollback scene distinguishes a focused socket Space tap from temporary pan', async ({ page }) => {
  await installFanout(page, true);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const receiverCard = (await sceneInteractionPoints(page)).cards.find(card => card.label === receiver)!;
  await page.mouse.click(receiverCard.title.x, receiverCard.title.y);
  const diagram = page.locator('.canvas-stage');
  const inspection = page.locator('.canvas-failure');
  // Rollback can mount a compact receiver before its incoming alias arrives.
  if ((await diagram.getAttribute('aria-label'))?.includes('1 hidden left port')) {
    const inspector = page.locator('#topology-binding-chooser');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('button', { name: 'Node menu' }).click();
    await inspector.getByRole('button', { name: 'Card size' }).click();
    await page.getByRole('button', { name: 'Fit all ports' }).click();
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    await expect(diagram).toBeFocused();
  }
  await page.keyboard.press(']');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Accept\./);
  const points = await sceneInteractionPoints(page);
  await page.keyboard.down('Space');
  await expect(inspection).not.toContainText('100 action connections selected');
  await page.mouse.move(points.high.x, points.low.y);
  await page.mouse.down();
  await page.mouse.move(points.high.x - 30, points.low.y + 30, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await expect(inspection).not.toContainText('100 action connections selected');
  expect((await moveSelectionInk(page)).camera).toEqual([points.camera[0]! - 30, points.camera[1]! + 30, points.camera[2]]);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await page.keyboard.press('Space');
  await expect(inspection).toContainText('100 action connections selected');
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
});

test('Pan moves selected card set with native drag, preserves selection, undoes once, and still pans blank canvas', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.width() ?? 0) > 1);
  const points = await sceneInteractionPoints(page);
  const first = points.cards.find(card => card.id === 'room-controller')!;
  const second = points.cards.find(card => card.id === 'schedule')!;
  const neighbor = points.cards.find(card => card.id === 'touch-panel')!;
  const select = page.getByRole('button', { name: 'Select tool' });
  const pan = page.getByRole('button', { name: 'Pan tool' });
  const status = page.locator('[data-selection-status]');
  await select.click();
  // Title text is an ordinary physical selection target when present; use it
  // for the first node, then extend the set with a physical body click.
  await page.mouse.click(first.title.x, first.title.y);
  await expect(status).toHaveText('1 node selected');
  for (const card of [second]) {
    await page.keyboard.down('Shift');
    await page.mouse.click(card.body.x, card.body.y);
    await page.keyboard.up('Shift');
  }
  await expect(status).toHaveText('2 nodes selected');
  const selected = [first.id, second.id].sort();
  await pan.click();
  await expect(pan).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toHaveText('2 nodes selected');

  const before = (await sceneState(page)).positions;
  const scale = points.camera[2]!;
  await page.mouse.move(first.body.x, first.body.y);
  await page.mouse.down();
  await page.mouse.move(first.body.x + 36, first.body.y + 24, { steps: 4 });
  await page.mouse.up();
  const after = (await sceneState(page)).positions;
  for (const [id, x, y] of before) {
    const moved = after.find(position => position[0] === id)!;
    if (selected.includes(id)) {
      expect(moved[1] - x).toBeCloseTo(36 / scale, 7);
      expect(moved[2] - y).toBeCloseTo(24 / scale, 7);
    } else expect(moved).toEqual([id, x, y]);
  }
  expect((await moveSelectionInk(page)).ids).toEqual(selected);
  await expect(status).toHaveText('2 nodes selected');
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 2 nodes · Undo');
  await page.keyboard.press('Control+z');
  expect((await sceneState(page)).positions).toEqual(before);
  expect((await moveSelectionInk(page)).ids).toEqual(selected);
  await expect(status).toHaveText('2 nodes selected');

  // An unselected card is a singleton even while the group remains selected.
  const singletonBefore = (await sceneState(page)).positions;
  await page.mouse.move(neighbor.body.x, neighbor.body.y);
  await page.mouse.down();
  await page.mouse.move(neighbor.body.x + 20, neighbor.body.y + 15, { steps: 3 });
  await page.mouse.up();
  const singletonAfter = (await sceneState(page)).positions;
  for (const [id, x, y] of singletonBefore) {
    const moved = singletonAfter.find(position => position[0] === id)!;
    if (id === neighbor.id) expect(moved).not.toEqual([id, x, y]);
    else expect(moved).toEqual([id, x, y]);
  }
  expect((await moveSelectionInk(page)).ids).toEqual(selected);

  // A blank-canvas drag changes only the camera, not node positions or selection.
  const blank = await sceneInteractionPoints(page);
  const blankBefore = (await sceneState(page)).positions;
  const blankCameraBefore = (await moveSelectionInk(page)).camera;
  await page.mouse.move(blank.low.x, blank.low.y);
  await page.mouse.down();
  await page.mouse.move(blank.low.x + 28, blank.low.y + 18, { steps: 3 });
  await page.mouse.up();
  expect((await sceneState(page)).positions).toEqual(blankBefore);
  const afterBlankPan = await moveSelectionInk(page);
  expect(afterBlankPan.camera).not.toEqual(blankCameraBefore);
  expect(afterBlankPan.ids).toEqual(selected);
  await expect(status).toHaveText('2 nodes selected');
});

test('0ms synthetic scene handles trusted pen, touch drift, a second finger, and cancellation without ghost clicks', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.width() ?? 0) > 1);
  await waitForRoutes(page);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const { cards, low, high, camera } = await sceneInteractionPoints(page);
  const status = page.locator('[data-selection-status]');
  const { body, id } = cards[0]!;
  const positions = (await sceneState(page)).positions;
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', pointerType: 'pen', ...body, button: 'left', buttons: 1, clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', pointerType: 'pen', ...body, button: 'left', buttons: 0, clickCount: 1 });
  await expect(status).toHaveText('1 node selected');
  expect((await moveSelectionInk(page)).ids).toEqual([id]);

  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...low, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: low.x + 4, y: low.y + 2, id: 1 }] });
  expect((await moveSelectionInk(page)).marquee).toBe(false);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...low, id: 1 }, { ...body, id: 2 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...high, id: 1 }, { x: body.x + 30, y: body.y, id: 2 }] });
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ marquee: true, camera });
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ marquee: false, ids: [id], camera });
  expect((await sceneState(page)).positions).toEqual(positions);
  await expect(status).toHaveText('1 node selected');

  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...high, id: 3 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...low, id: 3 }] });
  await expect.poll(() => moveSelectionInk(page)).toMatchObject({ marquee: true, camera });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(status).toHaveText('9 nodes selected');
  expect((await moveSelectionInk(page)).camera).toEqual(camera);
  expect((await sceneState(page)).positions).toEqual(positions);
});

test('connection inspector follows completed mouse, touch, and keyboard gestures without consuming selection or Undo', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.width() ?? 0) > 1);
  await waitForRoutes(page);
  const { cards } = await sceneInteractionPoints(page);
  const first = cards.find(card => card.id === 'room-controller')!;
  const second = cards.find(card => card.id !== first.id && card.body.x < 800)!;
  const panel = page.locator('#topology-binding-chooser');
  const stage = page.locator('.canvas-stage');
  const subject = panel.locator('.canvas-binding-node-name');
  const select = page.getByRole('button', { name: 'Select tool' });
  const positions = (await sceneState(page)).positions;

  await page.mouse.move(first.body.x, first.body.y);
  await page.mouse.down();
  await expect(panel).toBeHidden();
  await page.mouse.move(first.body.x + 4, first.body.y);
  await page.mouse.up();
  await expect(subject).toHaveText(first.label);
  await expect(stage).toBeFocused();
  expect((await sceneState(page)).positions).toEqual(positions);
  await expect(panel.getByRole('button', { name: /Auto ports|Expand ports|Remove from saved map/ })).toHaveCount(0);

  await page.mouse.move(first.body.x, first.body.y);
  await page.mouse.down();
  await page.mouse.move(first.body.x + 30, first.body.y + 16);
  await page.mouse.move(first.body.x, first.body.y);
  await page.mouse.up();
  await expect(subject).toHaveText(first.label);
  expect((await sceneState(page)).positions).toEqual(positions);

  await select.click();
  await page.keyboard.down('Shift');
  await page.mouse.click(second.body.x, second.body.y);
  await page.keyboard.up('Shift');
  await expect(subject).toHaveText(first.label);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...second.body, id: 1 }] });
  await expect(subject).toHaveText(first.label);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(subject).toHaveText(first.label);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...second.body, id: 2 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...second.body, x: second.body.x + 4, id: 2 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(subject).toHaveText(second.label);
  expect((await moveSelectionInk(page)).ids).toEqual([second.id]);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: false });

  await page.mouse.move(second.body.x, second.body.y);
  await page.mouse.down();
  await page.mouse.move(second.body.x + 34, second.body.y + 20);
  await page.mouse.up();
  const movedPositions = (await sceneState(page)).positions;
  expect(movedPositions.filter((position, index) => JSON.stringify(position) !== JSON.stringify(positions[index])).map(([id]) => id)).toEqual([second.id]);
  await expect(subject).toHaveText(second.label);

  await stage.focus();
  await page.keyboard.press('p');
  await expect(panel.locator('.canvas-binding-heading')).toBeFocused();
  const rows = panel.getByRole('list').getByRole('button');
  await rows.first().focus();
  await page.keyboard.press('Enter');
  await expect(panel.locator('.canvas-binding-heading')).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Bindings', exact: true })).toBeVisible();
  expect((await moveSelectionInk(page)).ids).toEqual([second.id]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Meta+z');
  expect((await sceneState(page)).positions).toEqual(movedPositions);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(stage).toBeFocused();
  expect((await moveSelectionInk(page)).ids).toEqual([second.id]);
  await page.keyboard.press('Control+z');
  expect((await sceneState(page)).positions).toEqual(positions);

  await page.mouse.click(second.body.x, second.body.y);
  await expect(panel).toBeVisible();
  await expect(subject).toHaveText(second.label);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect(stage).toBeFocused();
  await page.keyboard.press('p');
  await expect(subject).toHaveText(second.label);
  const blank = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const rect = stage.getContent().getBoundingClientRect();
    const point = { x: 100, y: rect.height - 60 };
    if (stage.getIntersection(point)) throw new Error('Expected canvas blank space');
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  await page.mouse.click(blank.x, blank.y);
  await expect(panel).toBeHidden();
});

test('exact connection inspector reports event ownership, preserves the move set, and respects Hidden', async ({ page }) => {
  const requests = await installFanout(page, false, true);
  const panel = page.locator('#topology-binding-chooser');
  const stage = page.locator('.canvas-stage');
  const { cards } = await sceneInteractionPoints(page);
  const publisher = cards.find(card => card.label === 'Publisher')!;
  await page.getByRole('button', { name: 'Select tool' }).click();
  await page.mouse.click(publisher.body.x, publisher.body.y);
  await expect(panel.getByRole('heading', { name: 'Bindings' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect(stage).toBeFocused();
  const { x, y } = await fanPrimitivePoint(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(panel).toBeHidden();
  await page.mouse.up();
  await expect(panel.getByRole('heading', { name: 'Binding details' })).toBeVisible();
  await expect(panel.locator('.canvas-binding-kind')).toHaveText('Event · delivers to');
  await expect(panel.locator('.canvas-binding-alias')).toHaveText('Subscribe');
  await expect(panel.locator('.canvas-binding-names').first()).toContainText('Publisher');
  await expect(panel.locator('.canvas-binding-names').first()).toContainText('Broadcast');
  await expect(panel.locator('.canvas-binding-names').nth(1)).toContainText('Receiver');
  await expect(panel.locator('.canvas-binding-names').nth(1)).toContainText('Subscribe');
  await expect(panel.locator('.canvas-binding-evidence')).toBeHidden();
  await expect(stage).toBeFocused();
  expect((await moveSelectionInk(page)).ids).toEqual([publisher.id]);
  await panel.getByRole('button', { name: 'Bindings', exact: true }).click();
  await expect(panel.getByRole('list').getByRole('button')).toHaveCount(1);
  await expect(panel.getByRole('heading', { name: 'Bindings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('radio', { name: 'Hidden' }).check();
  await page.keyboard.press('Escape');
  await page.mouse.click(x, y);
  await expect(panel).toBeHidden();
});

test('direct wire overlap replaces single trace across pages, narrows on choose, and restores on Escape or Close', async ({ page }, testInfo) => {
  test.skip(process.env.VITE_KONVA_READABLE === '0', 'Requires readable overlap ports');
  await installFanout(page, false, false, true);
  const panel = page.locator('#topology-binding-chooser');
  const heading = panel.locator('.canvas-binding-heading');
  const announcement = page.locator('.canvas-failure');
  const { cards } = await sceneInteractionPoints(page);
  const publisher = cards.find(card => card.label === 'Publisher')!;
  await page.getByRole('button', { name: 'Select tool' }).click();
  await page.mouse.click(publisher.title.x, publisher.title.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await expect(panel.getByRole('heading', { name: 'Bindings' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  const view = page.getByRole('button', { name: 'View', exact: true });
  await frame(page);

  // Use actual paths to locate a single wire and a shared segment. Native
  // mouse input below (not a shape fire or DOM event) exercises the picker.
  const measure = await page.evaluateHandle(() => {
    const stage = window.Konva!.stages[0]!;
    const origin = stage.getContent().getBoundingClientRect();
    const paint = stage.findOne<import('konva/lib/Shape.js').Shape>('.connection-selection-paint')!;
    const wires = stage.find<import('konva/lib/Shape.js').Shape>('.topology-wire');
    const pathContext = () => {
      const paths: { key: string; path: Path2D; points: number[][] }[] = [];
      let points: number[][] = [], path = new Path2D();
      const stroke = () => { if (points.length > 1) paths.push({ key: JSON.stringify(points), path, points }); };
      const context = { paths, beginPath() { points = []; path = new Path2D(); },
        moveTo(x: number, y: number) { points.push([x, y]); path.moveTo(x, y); },
        bezierCurveTo(...coords: [number, number, number, number, number, number]) { points.push(coords); path.bezierCurveTo(...coords); },
        lineTo() {}, closePath() {}, strokeShape: stroke, fillShape() {}, fill() {},
        stroke() { if (this.strokeStyle === '#b45309') stroke(); }, strokeStyle: '', fillStyle: '', lineWidth: 0 };
      return context;
    };
    const geometry = wires.map(wire => {
      const context = pathContext();
      const hit = wire.getHitFunc();
      hit.call(wire, context as unknown as Parameters<typeof hit>[0], wire);
      return { wire, paths: context.paths };
    });
    const hitContext = document.createElement('canvas').getContext('2d')!;
    hitContext.lineWidth = 14;
    const transform = stage.getAbsoluteTransform();
    const inverse = transform.copy().invert();
    let single: { x: number; y: number; ids: string[] } | undefined;
    let overlap: typeof single;
    const priorId = wires.find(wire => wire.getAttr('bindingAlias') === '0 Prior single')!.id();
    for (const { paths } of geometry) for (const { points } of paths) {
      let [x0, y0] = points[0]!;
      for (const [ax, ay, bx, by, x1, y1] of points.slice(1)) {
        for (const t of [0.2, 0.5, 0.8]) {
          const u = 1 - t;
          const screen = transform.point({ x: u ** 3 * x0! + 3 * u * u * t * ax! + 3 * u * t * t * bx! + t ** 3 * x1!,
            y: u ** 3 * y0! + 3 * u * u * t * ay! + 3 * u * t * t * by! + t ** 3 * y1! });
          const point = { x: Math.round(screen.x), y: Math.round(screen.y) };
          if (point.x < 10 || point.x > stage.width() - 440 || point.y < 10 || point.y > stage.height() - 10 ||
              !stage.getIntersection(point)?.hasName('topology-wire')) continue;
          const world = inverse.point(point);
          const ids = geometry.filter(candidate => candidate.paths.some(({ path }) => hitContext.isPointInStroke(path, world.x, world.y))).map(({ wire }) => wire.id()).sort();
          const client = { x: origin.left + point.x, y: origin.top + point.y, ids };
          if (ids.length === 1 && ids[0] === priorId) single = client;
          if (!ids.includes(priorId) && ids.length > (overlap?.ids.length ?? 0)) overlap = client;
        }
        x0 = x1; y0 = y1;
      }
    }
    const hitDraws: Record<string, number> = {};
    for (const layer of stage.getLayers()) {
      const name = layer.name();
      hitDraws[name] = 0;
      const drawHit = layer.drawHit;
      layer.drawHit = function (...args: Parameters<typeof drawHit>) {
        hitDraws[name]!++;
        return drawHit.apply(this, args);
      };
    }
    return (ids: string[] = []) => {
      const context = pathContext();
      const scene = paint.getSceneFunc();
      scene.call(paint, context as unknown as Parameters<typeof scene>[0], paint);
      const chosenPaths = geometry.filter(({ wire }) => ids.includes(wire.id())).flatMap(({ paths }) => paths);
      const endpoints = chosenPaths.flatMap(({ points }) => [points[0]!, points.at(-1)!.slice(-2)]);
      const sockets = stage.find('Circle').filter(socket => /^(socket-|overflow-takeoff-)/.test(socket.name()));
      return { single, overlap, hitDraws, amber: context.paths.map(({ key }) => key).sort(),
        expected: chosenPaths.map(({ key }) => key).sort(),
        expectedSockets: sockets.filter(socket => {
          const point = socket.getAbsolutePosition(stage);
          return socket.isVisible() && endpoints.some(([x, y]) => Math.hypot(point.x - x!, point.y - y!) < 1);
        }).map(socket => socket.name()).sort(),
        sockets: sockets.filter(socket => socket.getAttr('connectionSelected')).map(socket => socket.name()).sort(),
        traceVisible: paint.isVisible(), listening: wires.filter(wire => wire.isListening()).map(wire => wire.id()).sort() };
    };
  });
  const before = await measure.evaluate(read => read());
  expect(before.single).toBeDefined();
  expect(before.overlap?.ids).toHaveLength(20);
  const { single, overlap } = before;
  const click = ({ x, y }: { x: number; y: number }) => page.mouse.click(x, y);
  const expectInk = async (ids: string[]) => {
    const ink = await measure.evaluate((read, ids) => read(ids), ids);
    expect(ink.expected).toHaveLength(ids.length);
    expect(ink.amber).toEqual(ink.expected);
    expect(ink.sockets).toEqual(ink.expectedSockets);
    expect(ink.listening).toEqual(before.listening);
    return ink.sockets;
  };
  const unchanged = { ink: await moveSelectionInk(page), scene: await sceneState(page) };
  // With no prior inspector, cancelling a physical 20-wire bundle leaves the
  // inspector closed and does not change selection or canvas geometry.
  await click(overlap!);
  await expect(heading).toHaveText('Choose binding');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  expect(await sceneState(page)).toEqual(unchanged.scene);
  await click(overlap!);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();

  await click(single!);
  await expect(heading).toHaveText('Binding details');
  const prior = await announcement.textContent();
  expect(prior).toContain('0 Prior single');
  const priorSockets = await expectInk(single!.ids);
  expect(priorSockets).toHaveLength(2);
  await click(overlap!);
  await expect(heading).toHaveText('Choose binding');
  await expect(announcement).toHaveText(`Overlapping wire targets: ${overlap!.ids.length} bindings highlighted.`);
  await snapshot(page, 'overlap-trace-active');
  const overlapSockets = await expectInk(overlap!.ids);
  expect(overlapSockets.some(socket => !priorSockets.includes(socket))).toBe(true);
  expect(priorSockets.some(socket => !overlapSockets.includes(socket))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(heading).toHaveText('Binding details');
  await expect(announcement).toHaveText(prior!);
  expect(await expectInk(single!.ids)).toEqual(priorSockets);
  await click(overlap!);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(heading).toHaveText('Binding details');
  await expect(announcement).toHaveText(prior!);
  expect(await expectInk(single!.ids)).toEqual(priorSockets);

  await click(overlap!);
  const rows = panel.getByRole('list').getByRole('button');
  const next = panel.getByRole('button', { name: 'Next page' });
  const listed: string[] = [];
  for (;;) {
    listed.push(...await rows.evaluateAll(buttons => buttons.map(button => button.getAttribute('data-binding-id')!)));
    await expectInk(overlap!.ids);
    if (!await next.isEnabled()) break;
    await next.click();
  }
  expect(listed.sort()).toEqual(overlap!.ids);
  const chosen = rows.last();
  const chosenId = (await chosen.getAttribute('data-binding-id'))!;
  const chosenLabel = await chosen.getAttribute('aria-label');
  const chosenAlias = /Action call: Publisher, (.*?) to Receiver, Accept/.exec(chosenLabel ?? '')?.[1].replace(/, Owner$/, '');
  expect(chosenAlias).toBeTruthy();
  await chosen.click();
  await expect(panel).toBeVisible();
  await expect(heading).toHaveText('Binding details');
  await expect(panel.locator('.canvas-binding-alias')).toContainText(chosenAlias ?? '');
  await expect(panel.locator('.canvas-binding-names').first()).toContainText('Publisher');
  await expect(panel.locator('.canvas-binding-names').first()).toContainText('Owner');
  await expect(announcement).toContainText('to Receiver, Accept');
  await expectInk([chosenId]);
  await click(overlap!);
  await expect(heading).toHaveText('Choose binding');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expectInk([chosenId]);
  await frame(page);
  expect(await moveSelectionInk(page)).toEqual(unchanged.ink);
  expect(await sceneState(page)).toEqual(unchanged.scene);
  const after = await measure.evaluate(read => read());
  expect(after.hitDraws).toEqual(before.hitDraws);

  // In Selected-only, an existing exact trace intentionally filters picking
  // to one wire. Clear it first, then test that preview does not change hits.
  await page.locator('.canvas-stage').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.mouse.click(publisher.title.x, publisher.title.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await view.click();
  await page.getByRole('radio', { name: 'Selected connections only' }).check();
  await page.keyboard.press('Escape');
  await page.mouse.move(overlap!.x, overlap!.y);
  await frame(page);
  const beforeSelected = await measure.evaluate(read => read());
  await click(overlap!);
  await expect(heading).toHaveText('Choose binding');
  await expectInk(overlap!.ids);
  await frame(page);
  expect((await measure.evaluate(read => read())).hitDraws).toEqual(beforeSelected.hitDraws);

  await view.click();
  await page.getByRole('radio', { name: 'Hidden' }).check();
  await page.keyboard.press('Escape');
  expect((await measure.evaluate(read => read())).traceVisible).toBe(false);
  await click(overlap!);
  await expect(panel).toBeHidden();
  await testInfo.attach('overlap trace evidence', { body: JSON.stringify({ previous: single!.ids, overlap: overlap!.ids, chosenId, priorSockets, overlapSockets, hitDraws: after.hitDraws }, null, 2), contentType: 'application/json' });
  await snapshot(page, 'overlap-trace-hidden');
});

test('connection inspector remains nonmodal and dismissible at a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  const stage = page.locator('.canvas-stage');
  await stage.focus();
  await page.keyboard.press('p');
  const panel = page.locator('#topology-binding-chooser');
  const close = panel.getByRole('button', { name: 'Close' });
  await expect(close).toBeInViewport();
  const panelBox = (await panel.boundingBox())!;
  const stageBox = (await stage.boundingBox())!;
  expect(panelBox.x - stageBox.x).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Shift+Tab');
  await expect(stage).toBeFocused();
  await expect(panel).toBeVisible();
  // Re-enter via the explicit shortcut; the native close control remains in view.
  await page.keyboard.press('p');
  await close.click();
  await expect(panel).toBeHidden();
  await expect(stage).toBeFocused();
});

test('0ms synthetic Select announces the focused card and traces a keyboard-inspected socket without changing membership', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.width() ?? 0) > 1);
  const diagram = page.locator('.canvas-stage');
  const inspection = page.locator('.canvas-failure');
  const status = page.locator('[data-selection-status]');
  await page.getByRole('button', { name: 'Select tool' }).click();
  await expect(diagram).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(diagram).toHaveAttribute('aria-label', /^Schedule\. .*inspect port names/);
  expect(await diagram.getAttribute('title')).toBeNull();
  await page.keyboard.press('Shift+Space');
  await expect(status).toHaveText('1 node selected');
  await page.keyboard.press(']');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Scene call\./);
  await page.keyboard.press(']');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Clock sync\./);
  await page.keyboard.press('[');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Scene call\./);
  await page.keyboard.down('Space');
  await expect(inspection).not.toContainText('1 connection selected');
  await page.keyboard.up('Space');
  await expect(inspection).toContainText('Scene call, 1 connection selected.');
  await expect(diagram).toHaveAttribute('aria-label', /Port: Scene call\./);
  await expect(status).toHaveText('1 node selected');
  expect((await moveSelectionInk(page)).ids).toEqual(['schedule']);
  await page.keyboard.press('ArrowRight');
  await expect(diagram).toHaveAttribute('aria-label', /^Touch Panel\./);
  await expect(diagram).not.toHaveAttribute('aria-label', /Port:/);
  await expect(status).toHaveText('1 node selected');
  await page.keyboard.press('Escape');
  await expect(diagram).toHaveAttribute('aria-label', 'Room network diagram.');
  await expect(status).toHaveText('0 nodes selected');
});

test('450-card selection border stays readable at fitted and wheel zoom in both themes', async ({ page }, testInfo) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=450');
  await page.waitForFunction(() => {
    const stage = window.Konva?.stages[0];
    return stage && stage.width() > 1 && stage.find('.topology-card').length === 450 && stage.find('.topology-wire').length === 700;
  });
  await page.getByRole('button', { name: 'Select tool' }).click();
  await frame(page);
  const card = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const rect = stage.getContent().getBoundingClientRect();
    for (const card of stage.find('.topology-card')) {
      const body = card.findOne('Rect')!;
      const transform = body.getAbsoluteTransform();
      const point = transform.point({ x: body.width() / 2, y: body.height() / 2 });
      if (Math.abs(point.x - stage.width() / 2) > 120 || Math.abs(point.y - stage.height() / 2) > 100) continue;
      if (stage.getIntersection(point) === body) return { id: card.id(), x: rect.left + point.x, y: rect.top + point.y };
    }
    throw new Error('No dense card body hit close to the stage center');
  });
  await page.mouse.click(card.x, card.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  expect((await moveSelectionInk(page)).ids).toEqual([card.id]);

  const probes = [];
  for (const theme of ['light', 'dark']) {
    await selectTheme(page, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: 'Reset view', exact: true }).click();
    let fittedScale = 0;
    for (const zoom of ['fit', 'wheel']) {
      if (zoom === 'wheel') {
        await page.mouse.move(card.x, card.y);
        await page.mouse.wheel(0, -120);
        await expect.poll(async () => (await moveSelectionInk(page)).camera[2]).toBeGreaterThan(fittedScale);
      }
      await frame(page);
      const probe = await page.locator('.canvas-stage canvas').last().evaluate(canvas => {
        const stage = window.Konva!.stages[0]!;
        const outline = stage.findOne('.selection-outline')!;
        const surface = canvas as HTMLCanvasElement;
        const context = surface.getContext('2d')!;
        const ratio = surface.width / surface.getBoundingClientRect().width;
        const top = outline.getAbsoluteTransform().point({ x: outline.width() / 2, y: 0 });
        const color = getComputedStyle(document.documentElement).getPropertyValue('--nodel-topology-membership').trim().split(/\s+/).map(Number);
        const span = Math.ceil(8 * ratio);
        const { data } = context.getImageData(Math.floor(top.x * ratio), Math.floor((top.y - 4) * ratio), 1, span);
        let solid = 0, visible = 0;
        for (let i = 0; i < data.length; i += 4) {
          const distance = Math.max(...color.map((channel, index) => Math.abs(channel - data[i + index]!)));
          if (data[i + 3]! > 150 && distance <= 8) solid++;
          if (data[i + 3]! > 150 && distance <= 65) visible++;
        }
        return { scale: stage.scaleX(), solidCssPx: solid / ratio, visibleCssPx: visible / ratio, listening: outline.isListening() };
      });
      if (zoom === 'fit') {
        fittedScale = probe.scale;
        expect(fittedScale).toBeLessThan(0.2);
      }
      expect(probe.solidCssPx, `${theme} ${zoom} must show solid membership ink`).toBeGreaterThanOrEqual(1);
      expect(probe.visibleCssPx, `${theme} ${zoom} must show at least 2 px of membership ink`).toBeGreaterThanOrEqual(2);
      expect(probe.listening).toBe(false);
      probes.push({ theme, zoom, ...probe });
      await testInfo.attach(`${theme}-${zoom}`, { body: await page.locator('.canvas-stage').screenshot(), contentType: 'image/png' });
    }
  }
  await testInfo.attach('density-pixel-probe', { body: JSON.stringify(probes, null, 2), contentType: 'application/json' });
});

test('0ms rigid group uses one world delta, cancels outside, and leaves nonmembers and canvas unchanged', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.width() ?? 0) > 1);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const points = await sceneInteractionPoints(page);
  const anchor = points.cards.find(card => card.id === 'room-controller')!;
  const included = ['schedule', 'room-controller', 'projector-a', 'projector-b', 'audio-dsp', 'lighting'];
  for (const id of included) {
    const { body } = points.cards.find(card => card.id === id)!;
    await page.keyboard.down('Shift');
    await page.mouse.click(body.x, body.y);
    await page.keyboard.up('Shift');
  }
  const status = page.locator('[data-selection-status]');
  await expect(status).toHaveText('6 nodes selected');
  const excluded = points.cards.find(card => card.id === 'projector-b')!;
  await page.keyboard.down('Shift');
  await page.mouse.click(excluded.body.x, excluded.body.y);
  await page.keyboard.up('Shift');
  await expect(status).toHaveText('5 nodes selected');
  const members = included.filter(id => id !== excluded.id);
  const before = (await sceneState(page)).positions;
  const { x, y } = anchor.body;
  const scale = points.camera[2]!;
  expect(scale).not.toBe(1);

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 4 });
  await expect.poll(async () => (await sceneState(page)).positions).not.toEqual(before);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await sceneState(page)).positions).toEqual(before);
  expect((await moveSelectionInk(page)).ids).toEqual(members.sort());

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 45, y - 27, { steps: 4 });
  await page.mouse.up();
  const after = (await sceneState(page)).positions;
  for (const [id, originX, originY] of before) {
    const row = after.find(position => position[0] === id)!;
    if (members.includes(id)) {
      expect(row[1] - originX).toBeCloseTo(45 / scale, 7);
      expect(row[2] - originY).toBeCloseTo(-27 / scale, 7);
    } else expect(row).toEqual([id, originX, originY]);
  }
  expect((await moveSelectionInk(page)).camera).toEqual(points.camera);
  await expect(status).toHaveText('5 nodes selected');
  await expect(page.locator('[data-move-status]')).toHaveText('Moved 5 nodes · Undo');
  await page.getByRole('button', { name: 'Undo last move' }).click();
  expect((await sceneState(page)).positions).toEqual(before);
  expect((await moveSelectionInk(page)).camera).toEqual(points.camera);
  await expect(status).toHaveText('5 nodes selected');
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Undo last move' })).toBeDisabled();

  for (const shortcut of ['Control+z', 'Meta+z']) {
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + 30, y + 25, { steps: 3 }); await page.mouse.up();
    await expect(page.getByRole('button', { name: 'Undo last move' })).toBeEnabled();
    await page.keyboard.press(shortcut);
    expect((await sceneState(page)).positions).toEqual(before);
  }
});

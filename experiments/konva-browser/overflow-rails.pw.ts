import { expect, test, type Page } from '@playwright/test';
import { readablePortsEnabled, sceneCanvasCount, showFullArtwork } from './scene-acceptance';

const experimentOrigin = new URL(process.env.KONVA_EXPERIMENT_URL ?? 'http://127.0.0.1:4181').origin;
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

type RailSnapshot = {
  name: string;
  count: string;
  countVisible: boolean;
  countListening: boolean;
  y: number;
  bandHeight: number;
  pageTarget: { x: number; y: number; width: number; height: number };
  countTarget: { x: number; y: number; width: number; height: number };
  aliasTarget: { x: number; y: number; width: number; height: number };
  originX: number;
  socketOffsets: number[];
  cardHeight: number;
  firstRowY: number;
  lastRowY: number;
  topCenterGap: number;
  bottomCenterGap: number;
  scale: number;
};

async function captureRails(page: Page): Promise<RailSnapshot[]> {
  return page.evaluate(() => {
    type Shape = {
      name(): string; text(): string; x(): number; y(): number; width(): number; height(): number;
      visible(): boolean; isListening(): boolean; find(selector: string): Shape[]; getAbsolutePosition(top?: Shape): { x: number; y: number };
    };
    type Stage = Shape & { find(selector: string): Shape[]; x(): number; y(): number; scaleX(): number; scaleY(): number; container(): HTMLElement };
    const stage = (window as Window & { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    const card = stage?.find('.topology-card').find(candidate => candidate.find('Text').some(text => text.text() === 'Controller'));
    if (!stage || !card) throw new Error('Real Controller card is missing');
    const rails = card.find('Group').filter(group => group.name().startsWith('overflow-rail-') && group.visible());
    const cardRect = card.find('Rect').find(rect => rect.width() > 100);
    const sockets = card.find('Circle').filter(circle => circle.name().startsWith('socket-'));
    const rowCenters = [...new Set(sockets.map(socket => socket.y()))].sort((a, b) => a - b);
    const screenRect = stage.container().getBoundingClientRect();
    const target = (shape: Shape) => {
      const at = shape.getAbsolutePosition(stage);
      return { x: screenRect.left + stage.x() + at.x * stage.scaleX(), y: screenRect.top + stage.y() + at.y * stage.scaleY(), width: shape.width() * stage.scaleX(), height: shape.height() * stage.scaleY() };
    };
    return rails.map(group => {
      const page = group.find('.overflow-page-hit')[0];
      const count = group.find('.overflow-rail-hit')[0];
      const alias = group.find('.overflow-role-hit-alias')[0];
      const label = group.find('Text')[0];
      if (!page || !count || !alias || !label) throw new Error('Overflow rail is missing a hit target or count');
      const origin = group.getAbsolutePosition(stage);
       const socketOffsets = group.find('Circle').filter(socket => socket.name().startsWith('overflow-takeoff-') && socket.visible()).map(socket => socket.y()).sort((a, b) => a - b);
      return {
        name: group.name(), count: label.text(), countVisible: label.visible(), countListening: count.isListening(), y: group.y(), bandHeight: count.height(),
        pageTarget: target(page), countTarget: target(count), aliasTarget: target(alias), originX: screenRect.left + stage.x() + origin.x * stage.scaleX(), socketOffsets,
        cardHeight: cardRect?.height() ?? 0, firstRowY: rowCenters[0] ?? 0, lastRowY: rowCenters.at(-1) ?? 0,
        topCenterGap: (rowCenters[0] ?? 0) - 62, bottomCenterGap: (cardRect?.height() ?? 0) - (rowCenters.at(-1) ?? 0), scale: stage.scaleX()
      };
    });
  });
}

async function clickCanvasTarget(page: Page, target: { x: number; y: number }): Promise<void> {
  await page.mouse.click(target.x + 1, target.y + 1);
}

test('real topology overflow rails share measured bands, hit targets, and page by physical clicks', async ({ page }, testInfo) => {
  const actions = Object.fromEntries(Array.from({ length: 244 }, (_, index) => {
    const alias = `Action ${String(index).padStart(3, '0')}`;
    return [alias, { node: 'Controller', action: alias }];
  }));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== experimentOrigin) return route.abort('blockedbyclient');
    if (url.pathname === '/REST/nodeURLs' && route.request().method() === 'POST') return route.fulfill(json([]));
    if (url.pathname === '/REST' && route.request().method() === 'GET') return route.fulfill(json({ nodes: { Controller: {} } }));
    if (url.pathname === '/nodes/Controller/REST/remote' && route.request().method() === 'GET') return route.fulfill(json({ actions }));
    if (url.pathname === '/nodes/Controller/REST/remote/schema' && route.request().method() === 'GET') return route.fulfill(json({}));
    if (url.pathname === '/nodes/Controller/REST/remoteActions' && route.request().method() === 'GET') return route.fulfill(json({}));
    if (url.pathname === '/REST/nodeURLsForNode' && route.request().method() === 'POST') return route.fulfill(json([]));
    if (!url.pathname.startsWith('/REST/') && !url.pathname.startsWith('/nodes/')) return route.continue();
    throw new Error(`Unexpected local API request ${route.request().method()} ${url.pathname}`);
  });

  await page.goto('/topology-canvas.html?source=local');
  await expect(page.locator('[data-fixture-summary]')).toContainText('1 complete');
  await expect(page.locator('.canvas-stage canvas')).toHaveCount(sceneCanvasCount);
  await showFullArtwork(page);
  await expect.poll(async () => (await captureRails(page)).length).toBeGreaterThanOrEqual(1);
  // Growth keeps the camera fixed. Reframe explicitly before clicking the bottom rail.
  await page.getByRole('button', { name: 'Reset view' }).click();

  const before = await captureRails(page);
  const bottom = before.find(rail => rail.name === 'overflow-rail-right');
  expect(bottom).toBeDefined();
  expect(Number(bottom!.count)).toBeGreaterThanOrEqual(100);
  expect(bottom!.bandHeight).toBe(24);
  expect(bottom!.socketOffsets).toEqual([12]);
  expect(bottom!.countTarget.height).toBeCloseTo(24 * bottom!.scale, 1);
  expect(bottom!.aliasTarget.height).toBeCloseTo(10 * bottom!.scale, 1);
  expect(bottom!.pageTarget.width).toBeGreaterThanOrEqual(20 * bottom!.scale);
  expect(bottom!.pageTarget.height).toBeCloseTo(24 * bottom!.scale, 1);
  expect(bottom!.topCenterGap).toBe(37);
  expect(bottom!.bottomCenterGap).toBe(bottom!.topCenterGap);
  const leftBottom = before.find(rail => rail.name === 'overflow-rail-left')!;
  expect(leftBottom.pageTarget.width).toBe(bottom!.pageTarget.width);
  expect(leftBottom.countTarget.width).toBe(bottom!.countTarget.width);
  expect(leftBottom.countTarget.x - leftBottom.originX).toBeCloseTo(34 * leftBottom.scale, 1);
  expect(bottom!.countTarget.x - bottom!.originX).toBeCloseTo(-71 * bottom!.scale, 1);
  expect(leftBottom.pageTarget.x - leftBottom.originX).toBeCloseTo(10 * leftBottom.scale, 1);
  expect(bottom!.pageTarget.x - bottom!.originX).toBeCloseTo(-34 * bottom!.scale, 1);
  expect(bottom!.firstRowY).toBeGreaterThan(0);
  expect(bottom!.lastRowY).toBeGreaterThan(bottom!.firstRowY);
  await page.screenshot({ path: testInfo.outputPath('overflow-local-before.png'), animations: 'disabled' });

  await page.getByRole('button', { name: 'Zoom in' }).click();
  // Route framing can put the card near the canvas floor. Bring the physical
  // rail clear of the stage edge without changing scale or the card footprint.
  const stageBox = (await page.locator('.canvas-stage').boundingBox())!;
  const railAtZoom = (await captureRails(page)).find(rail => rail.name === 'overflow-rail-right')!;
  const panDistance = Math.max(0, Math.ceil(railAtZoom.pageTarget.y - stageBox.y - stageBox.height + 95));
  if (panDistance) {
    const origin = { x: stageBox.x + 12, y: stageBox.y + stageBox.height - 40 };
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(origin.x, origin.y - panDistance, { steps: 5 });
    await page.mouse.up();
  }
  const zoomedBottom = (await captureRails(page)).find(rail => rail.name === 'overflow-rail-right')!;
  expect(zoomedBottom.scale).toBeGreaterThan(bottom!.scale);
  expect(zoomedBottom.pageTarget.height).toBeCloseTo(24 * zoomedBottom.scale, 1);
  expect(zoomedBottom.topCenterGap).toBe(bottom!.topCenterGap);
  await page.screenshot({ path: testInfo.outputPath('overflow-local-zoomed.png'), animations: 'disabled' });

  await clickCanvasTarget(page, zoomedBottom.pageTarget);
  await expect.poll(async () => (await captureRails(page)).some(rail => rail.name === 'overflow-rail-right-above')).toBe(true);
  const both = await captureRails(page);
  expect(both.filter(rail => rail.name.startsWith('overflow-rail-left')).map(({ name, count }) => ({ name, count })))
    .toEqual([{ name: leftBottom.name, count: leftBottom.count }]);
  const above = both.find(rail => rail.name === 'overflow-rail-right-above')!;
  const below = both.find(rail => rail.name === 'overflow-rail-right')!;
  expect(Number(above.count)).toBeGreaterThan(0);
  expect(Number(below.count)).toBeGreaterThan(0);
  expect(above.bandHeight).toBe(below.bandHeight);
  expect(above.pageTarget.height).toBeCloseTo(below.pageTarget.height, 1);
  expect(above.socketOffsets).toEqual([12]);
  expect(below.socketOffsets).toEqual([12]);
  await page.screenshot({ path: testInfo.outputPath('overflow-local-both.png'), animations: 'disabled' });

  // Click the physical count target, not a programmatic Konva event: it must
  // open the endpoint chooser rather than paging the hidden socket window.
  await clickCanvasTarget(page, above.countTarget);
  await expect(page.locator('#topology-binding-chooser')).toBeVisible();
  await expect(page.locator('#topology-binding-chooser')).toContainText('hidden');
  await page.getByRole('button', { name: 'Close' }).click();
  await clickCanvasTarget(page, above.aliasTarget);
  await expect(page.locator('#topology-binding-chooser')).toBeVisible();
  await expect(page.locator('#topology-binding-chooser .canvas-binding-count')).toContainText('right overflow above · remote aliases');
  await page.getByRole('button', { name: 'Close' }).click();

  // The inverse physical page click returns to the first window and removes
  // only the upper rail; the fixed row centres/card footprint are unchanged.
  const upperAfter = await captureRails(page);
  await clickCanvasTarget(page, upperAfter.find(rail => rail.name === 'overflow-rail-right-above')!.pageTarget);
  await expect.poll(async () => (await captureRails(page)).every(rail => rail.name !== 'overflow-rail-right-above')).toBe(true);
  const returned = await captureRails(page);
  expect(returned.find(rail => rail.name === 'overflow-rail-right')?.cardHeight).toBe(bottom!.cardHeight);
  expect(returned.find(rail => rail.name === 'overflow-rail-right')?.firstRowY).toBe(bottom!.firstRowY);
  if (readablePortsEnabled) {
    await page.locator('.canvas-stage').focus();
    await page.keyboard.press('p');
    const inspector = page.locator('#topology-binding-chooser');
    const auto = inspector.getByRole('button', { name: 'Auto', exact: true });
    const size = inspector.getByRole('button', { name: 'Card size' });
    await inspector.getByRole('button', { name: 'Node menu' }).click();
    await size.click();
    const fitAll = inspector.getByRole('button', { name: 'Fit all ports' });
    await expect(auto).toHaveAttribute('aria-pressed', 'true');
    await fitAll.press('Enter');
    // The remembered resize owns the canvas until the save publishes. Do
    // not attempt a second edit while the first policy is still pending.
    await expect(fitAll).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector).toContainText('Requested 244 rows; fitted 244.');
    await expect.poll(async () => (await captureRails(page)).some(rail => rail.name === 'overflow-rail-right')).toBe(false);
    await auto.press('Enter');
    await expect(auto).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await captureRails(page)).find(rail => rail.name === 'overflow-rail-right')?.cardHeight).toBe(bottom!.cardHeight);
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    const lowerRight = async () => (await captureRails(page)).find(rail => rail.name === 'overflow-rail-right')!;
    const anchor = (await lowerRight()).pageTarget;
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.locator('[data-node-detail-choice][value="adaptive"]').check();
    await page.keyboard.press('Escape');

    const zoom = () => page.evaluate(() => {
      const stage = (window as Window & { Konva?: { stages?: { scaleX(): number }[] } }).Konva?.stages?.[0];
      if (!stage) throw new Error('Canvas stage is missing');
      return stage.scaleX();
    });
    for (let i = 0; i < 40; i++) {
      const scale = await zoom();
      if (scale >= .49 && scale <= .54) break;
      await page.mouse.move(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
      await page.keyboard.down('Control');
      try { await page.mouse.wheel(0, scale > .54 ? 100 : -100); }
      finally { await page.keyboard.up('Control'); }
      await expect.poll(zoom).not.toBe(scale);
    }
    await expect.poll(async () => (await lowerRight())?.countVisible).toBe(true);
    const half = await lowerRight();
    expect(half.scale).toBeGreaterThanOrEqual(.49);
    expect(half.scale).toBeLessThanOrEqual(.54);
    await clickCanvasTarget(page, half.pageTarget);
    await expect.poll(async () => (await captureRails(page)).some(rail => rail.name === 'overflow-rail-right-above')).toBe(true);
    const paged = await lowerRight();
    expect(paged.countVisible).toBe(true);
    expect(paged.countListening).toBe(true);
    await clickCanvasTarget(page, paged.countTarget);
    await expect(page.locator('#topology-binding-chooser')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(async () => (await lowerRight()).countVisible).toBe(false);
    const smaller = await lowerRight();
    expect(smaller.countListening).toBe(false);
    await clickCanvasTarget(page, smaller.countTarget);
    await expect(page.locator('#topology-binding-chooser')).toBeHidden();
  }
});

test('synthetic topology remains compact and network-silent with the shared rail geometry', async ({ page }, testInfo) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== experimentOrigin) return route.abort('blockedbyclient');
    if (url.pathname.startsWith('/REST') || url.pathname.startsWith('/nodes/')) throw new Error(`Synthetic source requested ${url.pathname}`);
    return route.continue();
  });
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await expect(page.locator('[data-fixture-summary]')).toHaveText('9 nodes · 14 edges');
  await expect(page.locator('.canvas-stage canvas')).toHaveCount(sceneCanvasCount);
  const geometry = await page.evaluate(() => {
    type Shape = { find(selector: string): Shape[]; name(): string; visible(): boolean; width(): number; height(): number; text(): string };
    const stage = (window as Window & { Konva?: { stages?: Array<{ find(selector: string): Shape[] }> } }).Konva?.stages?.[0];
    const cards = stage?.find('.topology-card') ?? [];
    return { cards: cards.length, rails: cards.flatMap(card => card.find('Group')).filter(shape => shape.name().startsWith('overflow-rail-') && shape.visible()).length };
  });
  expect(geometry).toEqual({ cards: 9, rails: 0 });
  await page.screenshot({ path: testInfo.outputPath('overflow-synthetic.png'), animations: 'disabled' });
});

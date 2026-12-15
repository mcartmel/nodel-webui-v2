import { expect, test } from '@playwright/test';
import type { Layer } from 'konva/lib/Layer.js';
import type { Group } from 'konva/lib/Group.js';
import type { Text as KonvaText } from 'konva/lib/shapes/Text.js';
import type { KonvaWindow } from './scene-acceptance';
import { fixtureEdges, fixtureNodes } from '../../src/experiments/konva-canvas/fixture';

declare const window: KonvaWindow;

test('adaptive wire compositing, selected-only hit ownership, zoom bands and device preferences', async ({ page }) => {
  await page.goto('/topology-canvas.html');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.find('.topology-wire').length ?? 0) > 0);
  const wireMode = (value: string) => page.locator(`[data-wire-visibility-choice][value="${value}"]`);
  const detailMode = (value: string) => page.locator(`[data-node-detail-choice][value="${value}"]`);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(wireMode('adaptive')).toBeVisible();
  await expect(wireMode('adaptive')).toBeChecked();
  const initial = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const wires = stage.findOne<Layer>('.wires');
    const trace = stage.findOne<Layer>('.trace-ink');
    return {
      layerOpacity: wires?.opacity(),
      compositedCanvasOpacity: getComputedStyle(wires!.getCanvas()._canvas).opacity,
      traceOpacity: trace?.opacity(),
      traceCanvasOpacity: getComputedStyle(trace!.getCanvas()._canvas).opacity,
      wires: stage.find('.topology-wire').length
    };
  });
  expect(initial.wires).toBeGreaterThan(0);
  expect(initial.layerOpacity).toBeGreaterThan(0);
  expect(initial.layerOpacity).toBe(1);
  expect(Number(initial.compositedCanvasOpacity)).toBeGreaterThan(0);
  expect(Number(initial.compositedCanvasOpacity)).toBeLessThan(1);
  expect(initial.traceOpacity).toBe(1);
  expect(initial.traceCanvasOpacity).toBe('1');

  await wireMode('selected').check();
  const noneSelected = await page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length);
  expect(noneSelected).toBe(0);
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length)).toBe(0);
  const graphSource = page.getByRole('combobox', { name: 'Graph source' });
  await graphSource.selectOption('50');
  await page.waitForURL('**/topology-canvas.html?nodes=50');
  await page.waitForFunction(() => window.Konva?.stages?.[0]?.find('.topology-card').length === 50);
  await page.waitForFunction(() => (window.Konva?.stages?.[0]?.find('.topology-wire').length ?? 0) > 0);
  expect(await page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length)).toBe(0);
  await graphSource.selectOption('9');
  await page.waitForURL('**/topology-canvas.html?nodes=9');
  await page.waitForFunction(() => window.Konva?.stages?.[0]?.find('.topology-card').length === 9);
  await page.getByRole('button', { name: 'Select tool' }).click();
  const connectedId = fixtureNodes.find(node => fixtureEdges.some(edge => edge.from.nodeId === node.id || edge.to.nodeId === node.id))!.id;
  const cardTitle = await page.evaluate((nodeId) => {
    const stage = window.Konva!.stages[0]!;
    const card = stage.find('.topology-card').find(group => group.id() === nodeId)! as Group;
    const title = card.findOne('.topology-node-title, .topology-node-title-link')!;
    const point = title.getAbsolutePosition();
    const rect = stage.getContent().getBoundingClientRect();
    return { x: rect.x + point.x + 10, y: rect.y + point.y + 6 };
  }, connectedId);
  await page.mouse.click(cardTitle.x, cardTitle.y);
  await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await wireMode('selected').check();
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length)).toBeGreaterThan(0);
  await wireMode('hidden').check();
  await expect(page.locator('[data-wire-hidden-note]')).toBeVisible();
  expect(await page.evaluate(() => window.Konva!.stages[0]!.getLayers().find(layer => layer.name() === 'wires')?.listening())).toBe(false);
  await page.getByRole('button', { name: 'Pan tool' }).click();
  const stage = page.locator('.canvas-stage');
  const stageBox = (await stage.boundingBox())!;
  const beforePan = await page.evaluate(() => window.Konva!.stages[0]!.position());
  await page.mouse.move(stageBox.x + 4, stageBox.y + 4);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + 44, stageBox.y + 44, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.position())).not.toEqual(beforePan);

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await wireMode('adaptive').check();
  await detailMode('adaptive').check();
  await page.getByRole('button', { name: 'View', exact: true }).press('Escape');
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  for (let i = 0; i < 28; i += 1) await zoomIn.click();
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.scaleX())).toBeGreaterThan(.6);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(Number(await page.evaluate(() => window.Konva!.stages[0]!.getLayers().find(layer => layer.name() === 'wires')?.getNativeCanvasElement().style.opacity))).toBeGreaterThan(.6);
  const zoomPoint = (await page.locator('.canvas-stage').boundingBox())!;
  await page.mouse.move(zoomPoint.x + zoomPoint.width / 2, zoomPoint.y + zoomPoint.height / 2);
  await page.evaluate(() => {
    const layer = window.Konva!.stages[0]!.findOne<Layer>('.wires') as Layer & { p2HitDraws: number };
    const drawHit = layer.drawHit.bind(layer);
    layer.p2HitDraws = 0;
    layer.drawHit = () => { layer.p2HitDraws += 1; return drawHit(); };
  });
  await page.mouse.wheel(0, 120);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await page.evaluate(() => (window.Konva!.stages[0]!.findOne<Layer>('.wires') as Layer & { p2HitDraws: number }).p2HitDraws)).toBe(1);
  for (let i = 0; i < 16; i += 1) await page.mouse.wheel(0, -120);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(Number(await page.evaluate(() => window.Konva!.stages[0]!.getLayers().find(layer => layer.name() === 'wires')?.getNativeCanvasElement().style.opacity))).toBeGreaterThan(.5);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await wireMode('full').check();
  await detailMode('full').check();
  await page.reload();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(wireMode('full')).toBeChecked();
  await expect(detailMode('full')).toBeChecked();
  const prefKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('nodel.konva.view.v1:')));
  expect(prefKey).toBeTruthy();
  await page.goto('/topology-canvas.html?compareWires=1');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await wireMode('hidden').check();
  await detailMode('adaptive').check();
  await page.goto('/topology-canvas.html');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(wireMode('full')).toBeChecked();
  await expect(detailMode('full')).toBeChecked();
});

test('trace canvas follows an actual card drag', async ({ page }) => {
  await page.goto('/topology-canvas.html');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.find('.topology-wire').length ?? 0) > 0);
  const wirePoint = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const content = stage.getContent().getBoundingClientRect();
    for (let y = 2; y < stage.height(); y += 4) for (let x = 2; x < stage.width(); x += 4) {
      const shape = stage.getIntersection({ x, y });
      if (shape?.hasName('topology-wire')) return { x: content.x + x, y: content.y + y, id: shape.id() };
    }
    return undefined;
  });
  expect(wirePoint).toBeTruthy();
  const edge = fixtureEdges.find(({ id }) => id === wirePoint!.id)!;
  await page.evaluate(edgeId => {
    const wire = window.Konva!.stages[0]!.find('.topology-wire').find(shape => shape.id() === edgeId)!;
    wire.fire('click', { evt: new MouseEvent('click', { button: 0 }) });
  }, wirePoint!.id);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const traceCanvasHash = () => page.evaluate(() => {
    const canvas = window.Konva!.stages[0]!.findOne<Layer>('.trace-ink')!.getCanvas()._canvas;
    const pixels = new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    let hash = 2166136261;
    let covered = 0;
    for (const pixel of pixels) { hash = Math.imul(hash ^ pixel, 16777619); if ((pixel & 0xff000000) !== 0) covered += 1; }
    return { hash: hash >>> 0, covered };
  });
  const beforePixels = await traceCanvasHash();
  expect(beforePixels.covered).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pan tool' }).click();
  const endpoint = await page.evaluate((nodeId) => {
    const stage = window.Konva!.stages[0]!;
    const group = stage.find('.topology-card').find(card => card.id() === nodeId)! as Group;
    const point = group.getAbsoluteTransform().point({ x: 60, y: 20 });
    const content = stage.getContent().getBoundingClientRect();
    return { x: content.x + point.x, y: content.y + point.y };
  }, edge.from.nodeId);
  await page.mouse.move(endpoint.x, endpoint.y);
  await page.mouse.down();
  await page.mouse.move(endpoint.x + 120, endpoint.y + 90, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true');
  const afterPixels = await traceCanvasHash();
  expect(afterPixels.hash).not.toBe(beforePixels.hash);
  const freshPixels = await page.evaluate(() => {
    const layer = window.Konva!.stages[0]!.findOne<Layer>('.trace-ink')!;
    layer.drawScene();
    const canvas = layer.getCanvas()._canvas;
    const pixels = new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    let hash = 2166136261;
    let covered = 0;
    for (const pixel of pixels) { hash = Math.imul(hash ^ pixel, 16777619); if ((pixel & 0xff000000) !== 0) covered += 1; }
    return { hash: hash >>> 0, covered };
  });
  expect(afterPixels).toEqual(freshPixels);
});

test('adaptive label ink crosses text, bar and omission bands without changing targets', async ({ page }) => {
  await page.goto('/topology-canvas.html');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.find('.topology-card').length ?? 0) > 0);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.locator('[data-node-detail-choice][value="adaptive"]').check();
  await page.keyboard.press('Escape');
  const setScale = async (target: number) => {
    const inButton = page.getByRole('button', { name: 'Zoom in' });
    const outButton = page.getByRole('button', { name: 'Zoom out' });
    for (let i = 0; i < 100; i += 1) {
      const scale = await page.evaluate(() => window.Konva!.stages[0]!.scaleX());
      if (Math.abs(scale - target) < .035) return;
      await (scale < target ? inButton : outButton).click();
    }
    throw new Error(`Could not reach zoom ${target}`);
  };
  const sample = async () => page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    stage.draw();
    const card = stage.find('.topology-card')[0]! as Group;
    const title = card.findOne<KonvaText>('.topology-node-title, .topology-node-title-link');
    if (!title) throw new Error('Card title is not mounted');
    const row = card.findOne('.topology-port-label') as unknown as { isVisible(): boolean } | undefined;
    const rowVisible: boolean = row ? Boolean(row.isVisible()) : false;
    const titleVisible: boolean = Boolean(title.isVisible());
    const titleName: string = String(title.text());
    const cardWidth: number = Number(card.width());
    const labels = stage.find('.topology-port-label') as unknown as KonvaText[];
    const barsFit: boolean = labels.every(label => Number(label.getAttr('adaptiveBarWidth')) <= label.width());
    return { titleVisible, rowVisible, titleName, cardWidth, barsFit };
  });
  await setScale(.8);
  const large = await sample();
  expect(large.titleVisible).toBe(true);
  await setScale(.5);
  const halfScale = await sample();
  expect(halfScale.titleVisible).toBe(true);
  expect(halfScale.rowVisible).toBe(true);
  const linkCursorPoint = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const rect = stage.container().getBoundingClientRect();
    const title = stage.find<KonvaText>('.topology-node-title, .topology-node-title-link').find(shape => shape.isVisible());
    const card = title?.findAncestor('.topology-card') as Group | undefined;
    if (!title || !card) throw new Error('Visible card title is not mounted');
    const point = card.getAbsoluteTransform().point({ x: title.x() + 5, y: title.y() + 5 });
    return { x: rect.left + point.x, y: rect.top + point.y };
  });
  await page.mouse.move(linkCursorPoint.x, linkCursorPoint.y);
  await page.evaluate(() => { window.Konva!.stages[0]!.container().style.cursor = 'pointer'; });
  await page.mouse.wheel(0, 120);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.scaleX())).toBeLessThan(.48);
  expect(await page.evaluate(() => window.Konva!.stages[0]!.container().style.cursor)).not.toBe('pointer');
  await setScale(.35);
  const medium = await sample();
  expect(medium.titleVisible).toBe(false);
  expect(medium.titleName.length).toBeGreaterThan(0);
  expect(medium.barsFit).toBe(true);
  const hoverPoint = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const rect = stage.container().getBoundingClientRect();
    const title = stage.find<KonvaText>('.topology-node-title, .topology-node-title-link').find(shape => !shape.isVisible());
    const card = title?.findAncestor('.topology-card') as Group | undefined;
    if (!title || !card) throw new Error('Collapsed card title is not mounted');
    const point = card.getAbsoluteTransform().point({ x: title.x() + 5, y: title.y() + 5 });
    return { x: rect.left + point.x, y: rect.top + point.y, name: title.text() };
  });
  await page.mouse.move(hoverPoint.x, hoverPoint.y);
  await expect(page.locator('.canvas-stage')).toHaveAttribute('title', `Name: ${hoverPoint.name}.`);
  await setScale(.1);
  const tiny = await sample();
  expect(tiny.titleVisible).toBe(false);
  expect(tiny.cardWidth).toBe(medium.cardWidth);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.locator('[data-node-detail-choice][value="full"]').check();
  const full = await sample();
  expect(full.titleVisible).toBe(true);
  expect(full.rowVisible).toBe(true);
});

test('base wire ink survives tracing, zooming, and Escape without a base redraw', async ({ page }) => {
  await page.goto('/topology-canvas.html');
  const surface = page.locator('.canvas-stage');
  await expect(surface).toHaveAttribute('data-route-ready', 'true');
  await surface.focus();
  const base = () => page.evaluate(() => window.Konva!.stages[0]!.findOne<Layer>('.wires')!.getNativeCanvasElement().toDataURL());
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const zoomedBase = await base();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.evaluate(() => window.Konva!.stages[0]!.findOne('.topology-wire')!.fire('click', { evt: new MouseEvent('click', { button: 0 }) }));
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await base()).toBe(zoomedBase);
  await surface.press('Escape');
  await expect.poll(() => page.evaluate(() => {
    const canvas = window.Konva!.stages[0]!.findOne<Layer>('.trace-ink')!.getNativeCanvasElement();
    return new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer).some(pixel => pixel !== 0);
  })).toBe(false);
  expect(await base()).toBe(zoomedBase);
});

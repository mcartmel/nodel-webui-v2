import { expect, test, type Page } from '@playwright/test';
import type { Layer } from 'konva/lib/Layer.js';
import type { Group } from 'konva/lib/Group.js';
import type { Text as KonvaText } from 'konva/lib/shapes/Text.js';
import type { KonvaWindow } from './scene-acceptance';
import { directCurves } from '../../src/experiments/konva-canvas/direct-wires';
import { curvePoint } from '../../src/experiments/konva-canvas/fixture';
import { fixtureEdges, fixtureNodes } from '../../src/experiments/konva-canvas/demo';

declare const window: KonvaWindow;

const projectorWire = fixtureEdges.find(edge => edge.id === 'controller-projector-a')!;

async function projectorWirePoint(page: Page) {
  const curves = directCurves(projectorWire, new Map(fixtureNodes.map(node => [node.id, node])), 'curved');
  const candidates = curves.flatMap(curve => [0.5, 0.25, 0.75].map(t => curvePoint(curve, t)));
  const { id } = projectorWire;
  await page.waitForFunction(id => window.Konva?.stages[0]?.find('.topology-wire').some(wire => wire.id() === id), id);
  return page.evaluate(async ({ id, candidates }) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const stage = window.Konva!.stages[0]!;
    const rect = stage.getContent().getBoundingClientRect();
    const transform = stage.getAbsoluteTransform();
    const hit = candidates.map(point => transform.point(point)).find(point => stage.getIntersection(point)?.id() === id);
    if (!hit) throw new Error(`No native hit on direct wire ${id}`);
    return { x: rect.left + hit.x, y: rect.top + hit.y };
  }, { id, candidates });
}

test('adaptive wire compositing, selected-only hit ownership, zoom bands and device preferences', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic');
  const budget = await page.evaluate(() => window.topologyStartupShell!.previewDeadline - performance.timeOrigin);
  expect([0, 3000]).toContain(budget);
  await page.waitForFunction(() => (window.Konva?.stages[0]?.find('.topology-wire').length ?? 0) > 0);
  const wireMode = (value: string) => page.locator(`[data-wire-visibility-choice][value="${value}"]`);
  const simplify = page.locator('[data-node-detail-choice]');
  const fade = page.locator('[data-wire-fade]');
  // Fit can start at 1:1 (fully opaque). Sample the 50–75% zoom band instead.
  const zoomOut = page.getByRole('button', { name: 'Zoom out' });
  for (let i = 0; i < 4; i += 1) {
    if (await page.evaluate(() => window.Konva!.stages[0]!.scaleX() <= .75)) break;
    await zoomOut.click();
  }
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(wireMode('all')).toBeVisible();
  await expect(wireMode('all')).toBeChecked();
  await expect(fade).toBeChecked();
  const initial = await page.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    const wires = stage.findOne<Layer>('.wires');
    const trace = stage.findOne<Layer>('.trace-ink');
    return {
      scale: stage.scaleX(),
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
  expect(initial.scale).toBeGreaterThanOrEqual(.5);
  expect(initial.scale).toBeLessThanOrEqual(.75);
  const expectedOpacity = .65 + (initial.scale - .5) / (.75 - .5) * (.85 - .65);
  expect(Number(initial.compositedCanvasOpacity)).toBeCloseTo(expectedOpacity, 5);
  expect(Number(initial.compositedCanvasOpacity)).toBeGreaterThan(0);
  expect(Number(initial.compositedCanvasOpacity)).toBeLessThan(1);
  expect(initial.traceOpacity).toBe(1);
  expect(initial.traceCanvasOpacity).toBe('1');

  await page.keyboard.press('Escape');
  const point = await projectorWirePoint(page);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await wireMode('selected').check();
  await page.keyboard.press('Escape');
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#topology-binding-chooser')).toBeHidden();
  const noneSelected = await page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length);
  expect(noneSelected).toBe(0);
  await expect.poll(() => page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length)).toBe(0);
  await expect(page.getByRole('combobox', { name: 'Graph source' })).toHaveCount(0);
  await page.goto('/topology-canvas.html?source=synthetic&nodes=50');
  await page.waitForURL(url => url.searchParams.get('nodes') === '50');
  await page.waitForFunction(() => window.Konva?.stages?.[0]?.find('.topology-card').length === 50);
  await page.waitForFunction(() => (window.Konva?.stages?.[0]?.find('.topology-wire').length ?? 0) > 0);
  expect(await page.evaluate(() => window.Konva!.stages[0]!.find('.topology-wire').filter(wire => wire.listening()).length)).toBe(0);
  await page.goto('/topology-canvas.html?source=synthetic&nodes=9');
  await page.waitForURL(url => url.searchParams.get('nodes') === '9');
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
  await wireMode('all').check();
  await fade.check();
  await simplify.check();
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
  await fade.uncheck();
  await simplify.uncheck();
  await page.reload();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(wireMode('all')).toBeChecked();
  await expect(fade).not.toBeChecked();
  await expect(simplify).not.toBeChecked();
  const prefKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('nodel.konva.view.v1:')));
  expect(prefKey).toBeTruthy();
});

test('trace canvas follows an actual card drag', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic');
  const wirePoint = await projectorWirePoint(page);
  await page.mouse.click(wirePoint.x, wirePoint.y);
  await expect(page.locator('#topology-binding-heading')).toHaveText('Binding details');
  await expect(page.locator('.canvas-binding-detail')).toContainText('Projector A');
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
  }, projectorWire.from.nodeId);
  await page.mouse.move(endpoint.x, endpoint.y);
  await page.mouse.down();
  await page.mouse.move(endpoint.x + 120, endpoint.y + 90, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await traceCanvasHash()).hash).not.toBe(beforePixels.hash);
  const afterPixels = await traceCanvasHash();
  expect(afterPixels.covered).toBeGreaterThan(0);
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
  await page.goto('/topology-canvas.html?source=synthetic');
  await page.waitForFunction(() => (window.Konva?.stages[0]?.find('.topology-card').length ?? 0) > 0);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  const simplify = page.locator('[data-node-detail-choice]');
  await simplify.check();
  await page.keyboard.press('Escape');
  const setScale = async (target: number) => {
    const inButton = page.getByRole('button', { name: 'Zoom in' });
    const outButton = page.getByRole('button', { name: 'Zoom out' });
    // Fit depends on available canvas height. The discrete zoom levels can
    // straddle a target, so sample inside its band rather than oscillating.
    for (let i = 0; i < 40; i += 1) {
      const scale = await page.evaluate(() => window.Konva!.stages[0]!.scaleX());
      if (Math.abs(scale - target) < Math.max(.035, target * .09)) return;
      await (scale < target ? inButton : outButton).click();
    }
    throw new Error(`Could not reach zoom ${target}`);
  };
  const sample = async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    return page.evaluate(() => {
      const stage = window.Konva!.stages[0]!;
      stage.draw();
      const card = stage.find('.topology-card')[0]! as Group;
      const title = card.findOne<KonvaText>('.topology-node-title, .topology-node-title-link');
      if (!title) throw new Error('Card title is not mounted');
      const row = card.findOne('.topology-port-label') as unknown as { isVisible(): boolean } | undefined;
      const status = card.findOne('.topology-card-status') as unknown as { isVisible(): boolean } | undefined;
      const rowVisible: boolean = row ? Boolean(row.isVisible()) : false;
      const titleVisible: boolean = Boolean(title.isVisible());
      const statusVisible: boolean = status ? Boolean(status.isVisible()) : false;
      const titleName: string = String(title.text());
      const titleFontSize: number = Number(title.fontSize());
      const cardWidth: number = Number(card.width());
      const labels = stage.find('.topology-port-label') as unknown as KonvaText[];
      const barsFit: boolean = labels.every(label => Number(label.getAttr('adaptiveBarWidth')) <= label.width());
      return { titleVisible, rowVisible, statusVisible, titleName, titleFontSize, cardWidth, barsFit };
    });
  };
  await setScale(1);
  expect((await sample()).titleFontSize).toBe(14);
  await setScale(.42);
  expect((await sample()).titleFontSize).toBe(19);
  await setScale(.24);
  expect((await sample()).titleFontSize).toBe(19);
  await setScale(.42);
  expect((await sample()).titleFontSize).toBe(19);
  await setScale(1);
  expect((await sample()).titleFontSize).toBe(14);
  await setScale(.8);
  const large = await sample();
  expect(large.titleVisible).toBe(true);
  expect(large.titleFontSize).toBe(14);
  await setScale(.55);
  const workingZoom = await sample();
  expect(workingZoom.titleVisible).toBe(true);
  expect(workingZoom.rowVisible).toBe(false);
  expect(workingZoom.statusVisible).toBe(false);
  await setScale(.5);
  const halfScale = await sample();
  expect(halfScale.titleVisible).toBe(true);
  expect(halfScale.rowVisible).toBe(false);
  expect(halfScale.statusVisible).toBe(false);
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
  await setScale(.42);
  const readable = await sample();
  expect(readable.titleVisible).toBe(true);
  expect(readable.titleFontSize).toBe(19);
  expect(readable.rowVisible).toBe(false);
  expect(readable.statusVisible).toBe(false);
  await setScale(.7);
  const ports = await sample();
  expect(ports.titleVisible).toBe(true);
  expect(ports.rowVisible).toBe(true);
  expect(ports.statusVisible).toBe(false);
  await setScale(.35);
  const medium = await sample();
  expect(medium.titleVisible).toBe(true);
  expect(medium.rowVisible).toBe(false);
  expect(medium.statusVisible).toBe(false);
  expect(medium.titleName.length).toBeGreaterThan(0);
  expect(medium.barsFit).toBe(true);
  await setScale(.24);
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
  await expect(page.locator('.canvas-stage')).toHaveAttribute('title', `Name: ${hoverPoint.name}`);
  await setScale(.1);
  const tiny = await sample();
  expect(tiny.titleVisible).toBe(false);
  expect(tiny.rowVisible).toBe(false);
  expect(tiny.statusVisible).toBe(false);
  expect(tiny.cardWidth).toBe(medium.cardWidth);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await simplify.uncheck();
  const full = await sample();
  expect(full.titleVisible).toBe(true);
  expect(full.rowVisible).toBe(true);
  expect(full.statusVisible).toBe(true);
  expect(full.titleFontSize).toBe(14);
  await simplify.check();
  const restored = await sample();
  expect(restored.titleVisible).toBe(false);
  expect(restored.rowVisible).toBe(false);
  expect(restored.statusVisible).toBe(false);
  expect(restored.titleFontSize).toBe(19);
});

test('foreground tracing preserves base wire ink through zoom; Escape restores neighborhood then all ink', async ({ page }) => {
  await page.goto('/topology-canvas.html?source=synthetic');
  const surface = page.locator('.canvas-stage');
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  const panel = page.locator('#topology-binding-chooser');
  type MeteredLayer = Layer & { wireHitDraws: number };
  const sample = () => page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const stage = window.Konva!.stages[0]!;
    const wires = stage.findOne<MeteredLayer>('.wires')!;
    const canvas = wires.getNativeCanvasElement();
    const trace = stage.findOne<Layer>('.trace-ink')!.getNativeCanvasElement();
    const pixels = (layer: HTMLCanvasElement) => layer.getContext('2d')!.getImageData(0, 0, layer.width, layer.height).data;
    const hasInk = (bytes: Uint8ClampedArray) => bytes.some((value, i) => i % 4 === 3 && value > 0);
    const base = pixels(canvas);
    return {
      baseHash: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', base)), byte => byte.toString(16).padStart(2, '0')).join(''),
      baseHasInk: hasInk(base), traceHasInk: hasInk(pixels(trace)), opacity: Number(getComputedStyle(canvas).opacity),
      hitDraws: wires.wireHitDraws, scale: stage.scaleX()
    };
  });
  const expectForegroundInkAt = (point: { x: number; y: number }) => expect.poll(() => page.evaluate(({ x, y }) => {
    const stage = window.Konva!.stages[0]!;
    const trace = stage.findOne<Layer>('.trace-ink')!;
    const cards = stage.findOne<Layer>('.cards')!;
    if (trace.getZIndex() <= cards.getZIndex() || trace.listening()) return false;
    const canvas = trace.getNativeCanvasElement();
    const rect = canvas.getBoundingClientRect();
    const px = Math.round((x - rect.left) * canvas.width / rect.width);
    const py = Math.round((y - rect.top) * canvas.height / rect.height);
    return canvas.getContext('2d')!.getImageData(px - 2, py - 2, 5, 5).data.some((value, i) => i % 4 === 3 && value > 0);
  }, point)).toBe(true);

  await expect(zoomIn).toBeEnabled();
  await page.evaluate(() => {
    const layer = window.Konva!.stages[0]!.findOne<MeteredLayer>('.wires')!;
    const drawHit = layer.drawHit.bind(layer);
    layer.wireHitDraws = 0;
    layer.drawHit = (...args) => { layer.wireHitDraws += 1; return drawHit(...args); };
  });
  await zoomIn.click();
  const zoomed = await sample();
  expect(zoomed.baseHasInk).toBe(true);
  expect(zoomed.traceHasInk).toBe(false);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  const wire = await projectorWirePoint(page);
  const before = await sample();
  expect(before.baseHasInk).toBe(true);
  expect(before.baseHash).not.toBe(zoomed.baseHash);

  await page.mouse.click(wire.x, wire.y);
  await expect(panel.locator('#topology-binding-heading')).toHaveText('Binding details');
  await expect(panel.locator('.canvas-binding-detail')).toContainText('Projector A');
  await expectForegroundInkAt(wire);
  const traced = await sample();
  expect(traced.baseHash).toBe(before.baseHash);
  expect(traced.opacity).toBeCloseTo(before.opacity * .25, 5);
  expect(traced.hitDraws).toBe(before.hitDraws);

  await zoomIn.click();
  await expectForegroundInkAt(await projectorWirePoint(page));
  const tracedZoom = await sample();
  expect(tracedZoom.scale).toBeGreaterThan(traced.scale);
  expect(tracedZoom.scale).toBeCloseTo(zoomed.scale, 8);
  expect(tracedZoom.baseHash).toBe(zoomed.baseHash);
  expect(tracedZoom.hitDraws).toBeGreaterThan(traced.hitDraws);

  // Dismissing the inspector removes the trace but leaves the inspected
  // card's neighborhood focused. That repaints base ink, not hit geometry.
  await surface.press('Escape');
  await expect(panel).toBeHidden();
  const neighborhood = await sample();
  expect(neighborhood.traceHasInk).toBe(false);
  expect(neighborhood.baseHasInk).toBe(true);
  expect(neighborhood.baseHash).not.toBe(zoomed.baseHash);
  expect(neighborhood.opacity).toBe(zoomed.opacity);
  expect(neighborhood.hitDraws).toBe(tracedZoom.hitDraws);

  // A second canvas Escape clears the neighborhood at the same zoom.
  await surface.press('Escape');
  const cleared = await sample();
  expect(cleared).toEqual({ ...zoomed, hitDraws: tracedZoom.hitDraws });
});

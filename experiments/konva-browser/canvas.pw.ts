import { expect, test, type Page } from '@playwright/test';
import { showFullArtwork } from './scene-acceptance';
import type { KonvaWindow } from './scene-acceptance';
import {
  curvePoint,
  portPoint,
  type Curve,
  type Point
} from '../../src/experiments/konva-canvas/fixture';
import { fixtureEdges, fixtureNodes } from '../../src/experiments/konva-canvas/demo';

const experimentPath = process.env.KONVA_EXPERIMENT_PATH ?? '/topology-canvas.html?source=synthetic';
const nodesById = new Map(fixtureNodes.map((node) => [node.id, node]));

type NativeShapeIdentity = { id: string; nativeId: number; className: string };
type NativeSceneIdentity = { cards: NativeShapeIdentity[]; wires: NativeShapeIdentity[] };
type NativeSceneState = { camera: { x: number; y: number; scaleX: number; scaleY: number }; nodes: { id: string; x: number; y: number }[] };

async function expectSyntheticLayers(page: Page): Promise<void> {
  // The area underlay belongs to remembered layouts, not synthetic fixtures.
  await expect.poll(() => page.evaluate(() => {
    const stage = (window as KonvaWindow).Konva?.stages[0];
    const layers = stage?.getLayers() ?? [];
    return Array.from(document.querySelectorAll('.canvas-stage canvas'), canvas =>
      layers.find(layer => layer.getNativeCanvasElement() === canvas)?.name() ?? 'unowned');
  })).toEqual(['wires', 'cards', 'trace-ink']);
}

async function nativeSceneIdentity(page: Page): Promise<NativeSceneIdentity> {
  return page.evaluate(() => {
    type NativeShape = { id(): string; getClassName(): string; _id: number };
    type NativeStage = { find(selector: string): NativeShape[] };
    const stages = (window as Window & { Konva?: { stages?: NativeStage[] } }).Konva?.stages;
    const stage = stages?.[0];
    if (!stage) throw new Error('Konva native stage registry is unavailable');
    const read = (selector: string) => stage.find(selector)
      .map((shape) => ({ id: shape.id(), nativeId: shape._id, className: shape.getClassName() }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { cards: read('.topology-card'), wires: read('.topology-wire') };
  });
}

async function nativeSceneState(page: Page): Promise<NativeSceneState> {
  return page.evaluate(() => {
    type NativeShape = { id(): string; x(): number; y(): number };
    type NativeStage = { position(): Point; scaleX(): number; scaleY(): number; find(selector: string): NativeShape[] };
    const stages = (window as Window & { Konva?: { stages?: NativeStage[] } }).Konva?.stages;
    const stage = stages?.[0];
    if (!stage) throw new Error('Konva native stage registry is unavailable');
    const position = stage.position();
    return {
      camera: { x: position.x, y: position.y, scaleX: stage.scaleX(), scaleY: stage.scaleY() },
      nodes: stage.find('.topology-card').map((shape) => ({ id: shape.id(), x: shape.x(), y: shape.y() })).sort((a, b) => a.id.localeCompare(b.id))
    };
  });
}

async function canvasPixelHashes(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const stage = (window as KonvaWindow).Konva!.stages[0]!;
    const hashes: Record<string, string> = {};
    for (const layer of stage.getLayers()) {
      const canvas = layer.getNativeCanvasElement();
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas pixel readback is unavailable');
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const digest = await crypto.subtle.digest('SHA-256', pixels);
      hashes[layer.name()] = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
    return hashes;
  });
}

async function nativeWireArtwork(page: Page): Promise<Record<string, { curves: Curve[]; arrow: Point[] }>> {
  return page.evaluate(() => Object.fromEntries((window as KonvaWindow).Konva!.stages[0]!.find('.topology-wire').map(wire => {
    const curves: Curve[] = [];
    let start: Point;
    let path: Point[] = [];
    let arrow: Point[] = [];
    const context = {
      beginPath() { path = []; },
      moveTo(x: number, y: number) { start = { x, y }; path.push(start); },
      bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number) {
        const end = { x, y };
        curves.push({ start, control1: { x: a, y: b }, control2: { x: c, y: d }, end });
        start = end;
      },
      lineTo(x: number, y: number) { path.push({ x, y }); },
      closePath() {}, strokeShape() {}, fillShape() { arrow = path; }
    };
    const shape = wire as import('konva/lib/Shape.js').Shape;
    shape.getHitFunc().call(shape, context as unknown as import('konva/lib/Context.js').Context, shape);
    return [wire.id(), { curves, arrow }];
  })));
}

async function assertPortGeometryAndInk(page: Page): Promise<void> {
  const artwork = await nativeWireArtwork(page);
  const samples = fixtureEdges.flatMap((edge) => {
    const { curves } = artwork[edge.id]!;
    const source = nodesById.get(edge.from.nodeId)!;
    const target = nodesById.get(edge.to.nodeId)!;
    const sourcePoint = portPoint(source, edge.from.portId);
    const targetPoint = portPoint(target, edge.to.portId);
    expect(curves[0]!.start.x).toBeCloseTo(sourcePoint.x, 3);
    expect(curves[0]!.start.y).toBeCloseTo(sourcePoint.y, 3);
    expect(curves.at(-1)!.end.x).toBeCloseTo(targetPoint.x, 3);
    expect(curves.at(-1)!.end.y).toBeCloseTo(targetPoint.y, 3);
    const nearSocket = (endpoint: Point, reverse: boolean) => {
      for (const curve of reverse ? curves.slice().reverse() : curves) {
        for (let i = 1; i <= 32; i++) {
          const point = curvePoint(curve, reverse ? 1 - i / 32 : i / 32);
          if (Math.hypot(point.x - endpoint.x, point.y - endpoint.y) >= 12) return point;
        }
      }
      throw new Error(`Wire ${edge.id} has no exposed socket lead`);
    };
    return [
      {
        edgeId: edge.id,
        endpoint: 'source',
        port: sourcePoint,
        ink: nearSocket(sourcePoint, false)
      },
      {
        edgeId: edge.id,
        endpoint: 'target',
        port: targetPoint,
        ink: nearSocket(targetPoint, true)
      }
    ];
  });
  const result = await page.evaluate((points) => {
    const stage = (window as KonvaWindow).Konva!.stages[0]!;
    const layers = stage.getLayers();
    const cards = layers.find(layer => layer.name() === 'cards')!.getNativeCanvasElement();
    const wires = layers.find(layer => layer.name() === 'wires')!.getNativeCanvasElement();
    const transform = stage.getAbsoluteTransform();
    const resolveColor = (token: string): number[] => {
      const context = document.createElement('canvas').getContext('2d');
      if (!context) return [0, 0, 0];
      const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
      context.fillStyle = /^(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color|#)/i.test(value) ? value : `rgb(${value})`;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const read = (canvas: HTMLCanvasElement, point: Point, radius = 2, threshold = 96, centerDx = 0, centerDy = 0) => {
      const context = canvas.getContext('2d');
      if (!context) return null;
      const rect = canvas.getBoundingClientRect();
      const ratioX = canvas.width / rect.width;
      const ratioY = canvas.height / rect.height;
      const pixel = transform.point(point);
      const x = Math.round(pixel.x * ratioX) + centerDx;
      const y = Math.round(pixel.y * ratioY) + centerDy;
      let best: { rgba: number[]; dx: number; dy: number } | undefined;
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const rgba = Array.from(context.getImageData(x + dx, y + dy, 1, 1).data);
          if (rgba[3]! > threshold && (!best || rgba[3]! > best.rgba[3]!)) best = { rgba, dx, dy };
        }
      }
      return best ?? null;
    };
    const surface = resolveColor('--nodel-surface');
    const wireColor = resolveColor('--nodel-muted');
    const background = resolveColor('--nodel-bg');
    const samples = points.map((point) => {
      const port = read(cards, point.port, 0);
      const wire = read(wires, point.ink, 3);
      const overlay = wire ? read(cards, point.ink, 0, -1, wire.dx, wire.dy) : null;
      if (!port || !wire || !overlay) return { edgeId: point.edgeId, endpoint: point.endpoint, port, wire, overlay, visibleContrast: 0 };
      const wireAlpha = wire.rgba[3]! / 255;
      const overlayAlpha = overlay.rgba[3]! / 255;
      const composite = background.map((_, index) => {
        const under = wire.rgba[index]! * wireAlpha + background[index]! * (1 - wireAlpha);
        return overlay.rgba[index]! * overlayAlpha + under * (1 - overlayAlpha);
      });
      const visibleContrast = Math.max(...composite.map((channel, index) => Math.abs(channel - background[index]!)));
      return { edgeId: point.edgeId, endpoint: point.endpoint, port, wire, overlay, visibleContrast };
    });
    return { surface, wireColor, background, samples };
  }, samples);
  expect(result.samples).toHaveLength(samples.length);
  expect(result.samples.length).toBeGreaterThan(0);
  for (const sample of result.samples) {
    expect(sample.port, `${sample.edgeId} ${sample.endpoint} port rim should have nonzero geometry`).not.toBeNull();
    expect(sample.port?.rgba.slice(0, 3), `${sample.edgeId} ${sample.endpoint} socket should match resolved surface color`).toEqual(result.surface);
    expect(sample.wire, `${sample.edgeId} ${sample.endpoint} Bezier should paint just outside the endpoint`).not.toBeNull();
    expect(sample.wire?.rgba.slice(0, 3).every((channel, index) => Math.abs(channel - result.wireColor[index]!) <= 3),
      `${sample.edgeId} ${sample.endpoint} visible wire should match resolved muted token ${result.wireColor.join(',')}`).toBe(true);
    expect(sample.overlay?.rgba[3], `${sample.edgeId} ${sample.endpoint} ink sample should be outside card fill and heavy shadow`).toBeLessThan(64);
    expect(sample.visibleContrast, `${sample.edgeId} ${sample.endpoint} composed ink should contrast against canvas background`).toBeGreaterThan(40);
  }
}

const nextPaint = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test('default nine-card direct wires join their sockets and keep a foreground trace through movement', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.includes('/REST')) requests.push(request.url()); });
  await page.goto(experimentPath);
  await showFullArtwork(page);
  await expectSyntheticLayers(page);
  const before = await nativeWireArtwork(page);
  expect(Object.keys(before).sort()).toEqual(fixtureEdges.map(edge => edge.id).sort());
  for (const edge of fixtureEdges) {
    const { curves, arrow } = before[edge.id]!;
    expect(curves[0]!.start, `${edge.id} source socket`).toEqual(portPoint(nodesById.get(edge.from.nodeId)!, edge.from.portId));
    expect(curves.at(-1)!.end, `${edge.id} destination socket`).toEqual(portPoint(nodesById.get(edge.to.nodeId)!, edge.to.portId));
    expect(arrow, `${edge.id} arrowhead`).toHaveLength(3);
  }
  const edge = fixtureEdges.find(({ id }) => id === 'controller-projector-a')!;
  const candidates = before[edge.id]!.curves.flatMap(curve => [0.5, 0.25, 0.75].map(t => curvePoint(curve, t)));
  const node = nodesById.get(edge.from.nodeId)!;
  const { point, drag } = await page.evaluate(({ id, candidates, dragWorld }) => {
    const stage = (window as KonvaWindow).Konva!.stages[0]!;
    const rect = stage.getContent().getBoundingClientRect();
    const transform = stage.getAbsoluteTransform();
    const toViewport = ({ x, y }: Point) => ({ x: rect.left + x, y: rect.top + y });
    const hit = candidates.map(candidate => transform.point(candidate)).find(candidate => stage.getIntersection(candidate)?.id() === id);
    if (!hit) throw new Error(`No native hit on direct wire ${id}`);
    return { point: toViewport(hit), drag: toViewport(transform.point(dragWorld)) };
  }, { id: edge.id, candidates, dragWorld: { x: node.x + node.width / 2, y: node.y + 24 } });
  const original = await nativeSceneIdentity(page);
  const base = await canvasPixelHashes(page);
  await page.mouse.click(point.x, point.y);
  const panel = page.getByRole('dialog', { name: /^Binding details/ });
  await expect(panel.locator('#topology-binding-heading')).toHaveText('Binding details');
  await expect.poll(async () => (await canvasPixelHashes(page))['trace-ink']).not.toBe(base['trace-ink']);
  const selected = await canvasPixelHashes(page);
  expect(selected.wires).toBe(base.wires);
  await page.getByRole('button', { name: 'Pan tool' }).click();
  await page.mouse.move(drag.x, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.x, drag.y + 35, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await canvasPixelHashes(page))['trace-ink']).not.toBe(selected['trace-ink']);
  await expect(panel.locator('#topology-binding-heading')).toHaveText('Binding details');
  expect(await nativeSceneIdentity(page)).toEqual(original);
  await expect.poll(async () => (await nativeSceneState(page)).nodes.find(card => card.id === node.id)?.y).toBeGreaterThan(node.y);
  const moved = (await nativeSceneState(page)).nodes.find(card => card.id === node.id)!;
  const movedCurves = (await nativeWireArtwork(page))[edge.id]!.curves;
  expect(movedCurves[0]!.start).toEqual(portPoint(node, edge.from.portId, moved));
  expect(movedCurves.at(-1)!.end).toEqual(before[edge.id]!.curves.at(-1)!.end);
  expect(requests).toEqual([]);
});

test('explicit source URLs navigate between complete deterministic fixtures', async ({ page }) => {
  const url = new URL(experimentPath, process.env.KONVA_EXPERIMENT_URL);
  url.searchParams.set('nodes', '9');
  await page.goto(url.href, { waitUntil: 'networkidle' });
  await expect(page.getByRole('combobox', { name: 'Graph source' })).toHaveCount(0);
  await expectSyntheticLayers(page);
  await expect(page.locator('[data-fixture-summary]')).toHaveText('9 nodes · 14 edges');
  expect((await nativeSceneIdentity(page)).cards).toHaveLength(9);
  expect((await nativeSceneIdentity(page)).wires).toHaveLength(14);

  url.searchParams.set('nodes', '50');
  await page.goto(url.href);
  await expect(page).toHaveURL(/(?:\?|&)nodes=50(?:&|$)/);
  await expect(page.locator('[data-fixture-summary]')).toHaveText('50 nodes · 77 edges');
  expect((await nativeSceneIdentity(page)).cards).toHaveLength(50);
  expect((await nativeSceneIdentity(page)).wires).toHaveLength(77);

  url.searchParams.set('nodes', '9');
  await page.goto(url.href);
  await expect(page).toHaveURL(/(?:\?|&)nodes=9(?:&|$)/);
  await expect(page.locator('[data-fixture-summary]')).toHaveText('9 nodes · 14 edges');
  expect((await nativeSceneIdentity(page)).cards).toHaveLength(9);
  expect((await nativeSceneIdentity(page)).wires).toHaveLength(14);
});

test('System stays selected and repaints the canvas until a stored theme overrides it', async ({ page, context }) => {
  await page.goto(experimentPath);
  const root = page.locator('html');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  const theme = page.getByRole('combobox', { name: 'Theme' });
  const storedTheme = () => page.evaluate(() => localStorage.getItem('nodel.theme'));
  await expect(theme).toHaveValue('system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expectSyntheticLayers(page);
  await page.keyboard.press('Escape');
  await showFullArtwork(page);
  await nextPaint(page);
  const lightScene = await canvasPixelHashes(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await storedTheme()).toBeNull();
  await nextPaint(page);
  const darkScene = await canvasPixelHashes(page);
  expect(darkScene.wires).not.toBe(lightScene.wires);
  expect(darkScene.cards).not.toBe(lightScene.cards);
  await assertPortGeometryAndInk(page);

  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(theme).toHaveValue('system');
  await theme.selectOption('light');
  expect(await storedTheme()).toBe('light');
  await page.reload();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(theme).toHaveValue('light');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await nextPaint(page);
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await canvasPixelHashes(page)).toEqual(lightScene);

  await theme.selectOption('system');
  expect(await storedTheme()).toBeNull();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme', 'light');

  const otherTab = await context.newPage();
  await otherTab.goto(experimentPath);
  await otherTab.getByRole('button', { name: 'View', exact: true }).click();
  await otherTab.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await expect(theme).toHaveValue('dark');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await otherTab.getByRole('combobox', { name: 'Theme' }).selectOption('system');
  await expect(theme).toHaveValue('system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await otherTab.close();
});

test('View direct styles change wire geometry and persist without remounting the scene', async ({ page }) => {
  const normal = new URL(experimentPath, process.env.KONVA_EXPERIMENT_URL);
  normal.searchParams.set('nodes', '9');
  await page.goto(normal.href);
  await expectSyntheticLayers(page);
  const initialScene = await nativeSceneState(page);
  const initialIdentity = await nativeSceneIdentity(page);
  const viewButton = page.getByRole('button', { name: 'View', exact: true });
  const openView = async () => { if (await viewButton.getAttribute('aria-expanded') !== 'true') await viewButton.click(); };
  await openView();
  const style = (value: string) => page.locator(`input[data-direct-style][value="${value}"]`);
  await expect(page.locator('input[data-direct-style]:visible')).toHaveCount(2);
  await expect(style('curved')).toBeChecked();
  const wireId = 'controller-projector-a';
  const curved = (await nativeWireArtwork(page))[wireId]!.curves;
  await style('straight').check();
  const straight = (await nativeWireArtwork(page))[wireId]!.curves;
  expect(straight).not.toEqual(curved);
  expect(straight[0]!.start).toEqual(curved[0]!.start);
  expect(straight.at(-1)!.end).toEqual(curved.at(-1)!.end);
  await page.getByRole('button', { name: 'More styles' }).click();
  await style('soft').check();
  const soft = (await nativeWireArtwork(page))[wireId]!.curves;
  expect(soft).not.toEqual(curved);
  expect(soft).not.toEqual(straight);
  await expect(page.getByRole('button', { name: 'Select tool' })).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => nativeSceneState(page)).toEqual(initialScene);
  expect(await nativeSceneIdentity(page)).toEqual(initialIdentity);
  await page.reload();
  await openView();
  await expect(style('soft')).toBeChecked();
  expect((await nativeWireArtwork(page))[wireId]!.curves).toEqual(soft);
});

test('View dismisses accessibly and wire choice falls back when storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key: string) {
      if (key.startsWith('nodel.konva.direct-style.')) throw new DOMException('blocked', 'SecurityError');
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('nodel.konva.direct-style.')) throw new DOMException('blocked', 'SecurityError');
      return setItem.call(this, key, value);
    };
  });
  await page.goto(experimentPath);
  const trigger = page.getByRole('button', { name: 'View', exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const curved = page.locator('input[data-direct-style][value="curved"]');
  const straight = page.locator('input[data-direct-style][value="straight"]');
  await expect(curved).toBeChecked();
  await straight.check();
  await expect(straight).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.locator('.canvas-stage').click({ position: { x: 4, y: 4 } });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 375, height: 667 });
  await trigger.click();
  await page.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const popoverBounds = await page.locator('[data-view-popover]').boundingBox();
  expect(popoverBounds).not.toBeNull();
  expect(popoverBounds!.x).toBeGreaterThanOrEqual(0);
  expect(popoverBounds!.x + popoverBounds!.width).toBeLessThanOrEqual(375);
  await page.reload();
  await trigger.click();
  await expect(curved).toBeChecked();
});

test('View focus preserves keyboard port inspection and Tab exit closes without canvas Escape', async ({ page }) => {
  const url = new URL(experimentPath, process.env.KONVA_EXPERIMENT_URL);
  url.searchParams.set('source', 'synthetic');
  url.searchParams.set('nodes', '9');
  await page.goto(url.href);
  const stage = page.locator('.canvas-stage');
  await expectSyntheticLayers(page);
  const select = page.getByRole('button', { name: 'Select tool' });
  await select.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await stage.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press(']');
  const inspected = await stage.getAttribute('aria-label');
  expect(inspected).toContain('Port:');

  const trigger = page.getByRole('button', { name: 'View', exact: true });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(stage).toHaveAttribute('aria-label', inspected!);
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await stage.focus();
  await expect(stage).toHaveAttribute('aria-label', inspected!);

  await trigger.click();
  // Focus starts at the first control; leave the popover by tabbing across
  // its enabled controls (one tab stop per radio group).
  for (let i = 0; i < 8 && await trigger.getAttribute('aria-expanded') === 'true'; i++) await page.keyboard.press('Tab');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(stage).toHaveAttribute('aria-label', inspected!);
});

test('View remains disabled until wired and the popover stays in a 600px viewport', async ({ page }) => {
  await page.route('**/assets/main-*.js', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    await route.continue();
  });
  const url = new URL(experimentPath, process.env.KONVA_EXPERIMENT_URL);
  url.searchParams.set('source', 'synthetic');
  url.searchParams.set('nodes', '9');
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const trigger = page.getByRole('button', { name: 'View', exact: true });
  await expect(trigger).toBeDisabled();
  await expect(trigger).toHaveCSS('opacity', '0.5');
  await expect(trigger).toHaveCSS('cursor', 'not-allowed');
  await page.keyboard.press('Tab');
  await expect(trigger).toBeDisabled();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 600, height: 800 });
  await page.locator('[data-topology-show-all], [data-topology-arrange]').evaluateAll(elements => elements.forEach(element => { (element as HTMLElement).hidden = false; }));
  await trigger.click();
  const bounds = await page.locator('[data-view-popover]').boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(600);
});

test('Back and Forward restore the retained stage and live controls from BFCache', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('pageshow', (event) => {
      const { dataset } = document.documentElement;
      if (event.persisted) dataset.restored = String(Number(dataset.restored ?? '0') + 1);
    });
  });
  const stageScale = () => page.evaluate(() => {
    const konva = (window as Window & { Konva?: { stages: Array<{ scaleX(): number }> } }).Konva;
    return konva?.stages[0]?.scaleX();
  });
  const first = new URL(experimentPath, process.env.KONVA_EXPERIMENT_URL);
  const second = new URL(first);
  second.searchParams.set('history', 'forward');
  const scene = page.locator('.canvas-stage canvas');
  const root = page.locator('html');
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });

  await page.goto(first.href);
  await expectSyntheticLayers(page);
  const firstScale = (await nativeSceneState(page)).camera.scaleX;
  expect(firstScale).toBeGreaterThan(0);
  await zoomIn.click();
  const zoomedFirst = firstScale * 1.15;
  await expect.poll(stageScale).toBeCloseTo(zoomedFirst, 8);
  await page.goto(second.href);
  await expect.poll(stageScale).toBeCloseTo(firstScale, 8);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  const zoomedSecond = firstScale / 1.15;
  await expect.poll(stageScale).toBeCloseTo(zoomedSecond, 8);

  for (let restore = 1; restore <= 2; restore += 1) {
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(first.href);
    await expect(root).toHaveAttribute('data-restored', String(restore));
    await expectSyntheticLayers(page);
    await expect.poll(stageScale).toBeCloseTo(zoomedFirst, 8);
    await page.getByRole('button', { name: 'Reset view' }).click();
    await expect.poll(stageScale).toBeCloseTo(firstScale, 8);
    await zoomIn.click();
    await expect.poll(stageScale).toBeCloseTo(zoomedFirst, 8);

    await page.goForward({ waitUntil: 'commit' });
    await expect(page).toHaveURL(second.href);
    await expect(root).toHaveAttribute('data-restored', String(restore));
    await expectSyntheticLayers(page);
    await expect.poll(stageScale).toBeCloseTo(zoomedSecond, 8);
  }
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
  await expect(scene).toHaveCount(0);
  expect(await stageScale()).toBeUndefined();
});

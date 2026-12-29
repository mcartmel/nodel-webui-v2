// Run with `node test/konva-direct-wires.browser.mjs`; synthetic standalone canvas only.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser-only fixture imports and Konva globals are injected at runtime */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
const errors = [];
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  page.on('worker', worker => errors.push(`Unexpected routing worker ${worker.url()}`));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || /\/REST(?:\/|$)/i.test(url.pathname)) {
      errors.push(`Unexpected request ${route.request().method()} ${url.href}`);
      return route.abort();
    }
    if (url.pathname === '/src/experiments/konva-canvas/preview-entry.ts') {
      return route.fulfill({ contentType: 'text/javascript', body: '' });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    window.captureDirectPath = id => {
      const shape = window.Konva.stages[0].findOne(`#${id}`);
      const commands = [];
      const context = {
        beginPath() {}, moveTo(...args) { commands.push(['M', ...args]); },
        lineTo(...args) { commands.push(['L', ...args]); },
        bezierCurveTo(...args) { commands.push(['C', ...args]); },
        quadraticCurveTo(...args) { commands.push(['Q', ...args]); }, closePath() {},
        strokeShape() {}, fillShape() {},
      };
      shape.getHitFunc().call(shape, context, shape);
      return commands;
    };
  });

  // No router parameter: exercise the ordinary, non-schematic default page.
  await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
  await page.evaluate(async () => {
    const { fixtureNodes, fixtureEdges } = await import('/src/experiments/konva-canvas/demo.ts');
    const card = (id, x, y) => ({ id, name: id, x, y, width: 150, ports: [
      { id: 'out', label: 'Out', direction: 'out', side: 'right' },
      { id: 'in', label: 'In', direction: 'in', side: 'left' },
    ] });
    fixtureNodes.splice(0, Infinity, card('direct-a', 60, 120), card('direct-b', 620, 120), card('between', 340, 120),
      card('direct-c', 60, 350), card('direct-d', 620, 350),
      card('right-source', 620, 610), card('left-target', 60, 610),
      card('lower', 60, 840), card('upper', 620, 760));
    const link = (id, from, to) => ({ id, from: { nodeId: from, portId: 'out' }, to: { nodeId: to, portId: 'in' } });
    fixtureEdges.splice(0, Infinity, link('direct-ab', 'direct-a', 'direct-b'),
      link('direct-cd', 'direct-c', 'direct-d'), link('duplicate-cd', 'direct-c', 'direct-d'),
      link('backwards', 'right-source', 'left-target'), link('diagonal', 'lower', 'upper'));
    // The fixture bypasses preview-entry, including its normal toolbar setup.
    const { bindCanvasToolbar } = await import('/src/experiments/konva-canvas/canvas-toolbar.ts');
    bindCanvasToolbar(document.querySelector('.experiment-shell'));
    const { mountSynthetic } = await import('/src/experiments/konva-canvas/test-adapter.ts');
    if (!mountSynthetic()) throw new Error('Standalone direct-wire fixture did not mount');
  });
  await page.waitForFunction(() => {
    const stage = window.Konva?.stages?.[0];
    return stage?.findOne('#direct-a') && stage.findOne('#direct-b') && stage.findOne('#direct-ab');
  });
  assert.equal(new URL(page.url()).searchParams.has('router'), false, 'default route has no router override');
  assert.equal(await page.locator('[data-schematic-status]').isVisible(), false, 'standalone default is not schematic');
  assert.equal(await page.locator('[data-direct-style]:checked').inputValue(), 'curved');
  assert.equal(await page.locator('[data-router-engine], [data-shared-channels], [data-connection-representation]').count(), 0);
  await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    stage.scale({ x: 0.75, y: 0.75 }); stage.position({ x: 90, y: 10 }); stage.draw();
  });

  const pose = () => page.evaluate(() => {
    const stage = window.Konva.stages[0];
    return stage.find('.topology-card').map(card => [card.id(), card.x(), card.y()]);
  });
  const cardsBefore = await pose();
  const stylePaths = {};
  const view = page.getByRole('button', { name: 'View', exact: true });
  for (const [value, label] of [['straight', 'Straight'], ['curved', 'Curved'], ['soft', 'Soft directional']]) {
    await view.click();
    if (value === 'soft') await page.getByRole('button', { name: 'More styles' }).click();
    const choice = page.locator(`[data-direct-style][value="${value}"]`);
    await choice.check();
    await page.keyboard.press('Escape');
    await page.waitForFunction(expected => document.querySelector('[data-direct-style]:checked')?.value === expected, value);
    // An aligned forward wire is intentionally identical in every style.
    stylePaths[value] = await page.evaluate(() => window.captureDirectPath('diagonal'));
    assert.ok(stylePaths[value].length > 1, `${label} produces a path`);
    assert.deepEqual(await pose(), cardsBefore, `${label} changes wire presentation without moving cards`);
    assert.equal(await page.locator('[data-wire-choice]').count(), 0, 'legacy router choices are not exposed');
    // The source on the right must go left, and the target on the left
    // must accept the wire from the left. Check actual ink and both hits.
    await page.waitForFunction(style => {
      const stage = window.Konva.stages[0];
      if (JSON.parse(document.querySelector('.canvas-stage').dataset.routeStatus).style !== style) return false;
      const canvas = stage.findOne('.wires').getNativeCanvasElement();
      const [, , y] = window.captureDirectPath('backwards')[0];
      const [, , forwardY] = window.captureDirectPath('diagonal')[0];
      return [[770 + 18, y, 'backwards'], [60 - 18, y, 'backwards'],
        [770 + 18, y - 18, 'backwards'], [60 - 18, y - 18, 'backwards'],
        [210 + 18, forwardY, 'diagonal']].every(([x, y, id]) => {
        const pt = stage.getAbsoluteTransform().point({ x, y });
        const pixels = canvas.getContext('2d').getImageData(pt.x - 1, pt.y - 1, 3, 3).data;
        return stage.getIntersection(pt)?.id() === id && pixels.some((v, i) => i % 4 === 3 && v);
      });
    }, value, { timeout: 2500 });
  }
  assert.notDeepEqual(stylePaths.straight, stylePaths.curved, 'Straight and Curved have distinct geometry');
  assert.notDeepEqual(stylePaths.curved, stylePaths.soft, 'Curved and Soft directional have distinct geometry');

  // Drag/cancel restores the original position; a committed movement is undoable.
  const beforeDrag = await page.evaluate(() => window.captureDirectPath('direct-ab'));
  await page.locator('[data-canvas-tool="select"]').click();
  const point = world => page.evaluate(world => {
    const stage = window.Konva.stages[0], rect = stage.getContent().getBoundingClientRect();
    const screen = stage.getAbsoluteTransform().point(world);
    return { x: screen.x + rect.left, y: screen.y + rect.top };
  }, world);
  const dragCard = async dy => {
    const start = await point({ x: 120, y: 145 });
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x, start.y + dy, { steps: 5 });
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#direct-a').y() !== 120);
    return { start, y: await page.evaluate(() => window.Konva.stages[0].findOne('#direct-a').y()) };
  };
  await dragCard(50);
  assert.notDeepEqual(await page.evaluate(() => window.captureDirectPath('direct-ab')), beforeDrag, 'held drag updates the binding');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#direct-a').y() === 120);
  assert.deepEqual(await pose(), cardsBefore, 'cancel restores the original card layout');
  assert.deepEqual(await page.evaluate(() => window.captureDirectPath('direct-ab')), beforeDrag);
  const committed = await dragCard(50);
  await page.mouse.up();
  await page.waitForFunction(y => window.Konva.stages[0].findOne('#direct-a').y() === y, committed.y);
  await page.locator('[data-canvas-undo]').click();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#direct-a').y() === 120);
  assert.deepEqual(await pose(), cardsBefore, 'Undo restores the original card layout');

  // Select a wire at a real hit-test point; verify its inspector and foreground trace.
  const opacity = () => page.evaluate(() => Number(window.Konva.stages[0].findOne('.wires').getNativeCanvasElement().style.opacity));
  const baseline = await opacity();
  assert.ok(baseline > 0);
  const wirePoint = await page.waitForFunction(() => {
    const stage = window.Konva.stages[0];
    const rect = stage.getContent().getBoundingClientRect();
    const [, , y] = window.captureDirectPath('direct-ab')[0];
    const hit = stage.getAbsoluteTransform().point({ x: 275, y });
    return stage.getIntersection(hit)?.id() === 'direct-ab' && { x: hit.x + rect.left, y: hit.y + rect.top };
  }, undefined, { timeout: 2500 }).then(handle => handle.jsonValue());
  assert.ok(wirePoint, 'direct wire has a pickable hit target');
  await page.mouse.click(wirePoint.x, wirePoint.y);
  const inspector = page.locator('#topology-binding-chooser');
  await inspector.waitFor({ state: 'visible' });
  assert.equal(await opacity(), baseline * 0.25);
  await page.waitForFunction(() => {
    const stage = window.Konva.stages[0], layer = stage.findOne('.trace-ink');
    const [, , y] = window.captureDirectPath('direct-ab')[0];
    const point = stage.getAbsoluteTransform().point({ x: 415, y });
    const canvas = layer.getNativeCanvasElement();
    const pixels = canvas.getContext('2d').getImageData(point.x - 2, point.y - 2, 5, 5).data;
    return layer.isVisible() && layer.zIndex() > stage.findOne('.cards').zIndex() &&
      stage.getIntersection(point)?.findAncestor('.topology-card')?.id() === 'between' && pixels.some((v, i) => i % 4 === 3 && v);
  }, undefined, { timeout: 2500 });
  const canvas = page.locator('.canvas-stage');
  const subject = inspector.locator('.canvas-binding-node-name');
  const hasTrace = () => page.evaluate(() => {
    const ink = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
    return new Uint32Array(ink.getContext('2d').getImageData(0, 0, ink.width, ink.height).data.buffer).some(Boolean);
  });
  await canvas.focus();
  await page.keyboard.press('ArrowRight');
  await expect(canvas).toHaveAttribute('aria-label', /^direct-b\./);
  await expect(subject).toHaveText('direct-a');
  await expect(inspector.getByRole('heading', { name: 'Binding details', exact: true })).toBeVisible();
  await expect.poll(hasTrace).toBe(true);
  assert.equal(await opacity(), baseline * 0.25);
  await page.keyboard.press('p');
  await expect(subject).toHaveText('direct-b');
  await expect(inspector.getByRole('heading', { name: 'Bindings', exact: true })).toBeVisible();
  await expect.poll(hasTrace).toBe(false);
  assert.equal(await opacity(), baseline);
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'hidden', timeout: 2500 });
  const y = await page.evaluate(() => window.captureDirectPath('direct-cd')[0][2]);
  const overlap = await point({ x: 275, y });
  await page.mouse.click(overlap.x, overlap.y);
  const chooser = page.locator('#topology-binding-chooser');
  await chooser.waitFor({ state: 'visible', timeout: 2500 });
  assert.equal(await opacity(), baseline * 0.25);
  await page.keyboard.press('ArrowRight');
  await expect(canvas).toHaveAttribute('aria-label', /^between\./);
  await expect(chooser.getByRole('heading', { name: 'Choose binding', exact: true })).toBeVisible();
  await expect.poll(hasTrace).toBe(true);
  await page.keyboard.press('p');
  await expect(subject).toHaveText('between');
  await expect(inspector.getByRole('heading', { name: 'Bindings', exact: true })).toBeVisible();
  await expect.poll(hasTrace).toBe(false);
  assert.equal(await opacity(), baseline);
  await page.keyboard.press('Escape');

  // The new marquee must not inherit A's neighbourhood opacity. Sample the
  // same span below under both selections rather than relying on a theme.
  await view.click();
  await page.getByLabel('Selected connections only').check();
  await page.keyboard.press('Escape');
  const click = async (x, y) => { const p = await point({ x, y }); await page.mouse.click(p.x, p.y); };
  const wireAlpha = async visible => {
    await page.waitForFunction(({ visible, y }) => {
      const stage = window.Konva.stages[0];
      const hit = stage.getIntersection(stage.getAbsoluteTransform().point({ x: 275, y }));
      return !!hit?.hasName('topology-wire') === visible;
    }, { visible, y }, { timeout: 2500 });
    return page.evaluate(y => {
      const stage = window.Konva.stages[0];
      const p = stage.getAbsoluteTransform().point({ x: 275, y });
      const canvas = stage.findOne('.wires').getNativeCanvasElement();
      const data = canvas.getContext('2d').getImageData(p.x - 2, p.y - 3, 5, 7).data;
      return Math.max(...data.filter((_, i) => i % 4 === 3));
    }, y);
  };
  await click(120, 375);
  const normalAlpha = await wireAlpha(true);
  assert.ok(normalAlpha > 0);
  await click(120, 145);
  assert.equal(await wireAlpha(false), 0);
  const start = await point({ x: 35, y: 300 }), end = await point({ x: 820, y: 565 });
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 }); await page.mouse.up();
  assert.equal(await wireAlpha(true), normalAlpha, 'marquee restores normal ink on the newly visible pair');
  assert.deepEqual(errors, []);
  process.stdout.write('Chromium: direct-wire styles, visible and pickable socket leads, layout stability, movement cancel/Undo, wire selection and foreground trace passed.\n');
} finally {
  await browser?.close();
  await server.close();
}

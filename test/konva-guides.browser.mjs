// Run with `node test/konva-guides.browser.mjs`; synthetic standalone canvas only.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- fixture modules and Konva globals are injected at runtime */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
const errors = [];
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: dpr, hasTouch: true });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('worker', worker => errors.push(`Unexpected worker ${worker.url()}`));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || /\/REST(?:\/|$)/i.test(url.pathname)) {
        errors.push(`Unexpected request ${route.request().method()} ${url.href}`);
        return route.abort();
      }
      if (url.pathname === '/src/experiments/konva-canvas/preview-entry.ts') return route.fulfill({ contentType: 'text/javascript', body: '' });
      return route.continue();
    });

    async function mount(tool) {
      await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
      await page.evaluate(async () => {
        const { fixtureNodes, fixtureEdges } = await import('/src/experiments/konva-canvas/demo.ts');
        const card = (id, x, y) => ({ id, name: id, x, y, width: 218, ports: [] });
        fixtureNodes.splice(0, Infinity, card('moving', 100, 100), card('stationary-x', 182, 100),
          card('stationary-y', 100, 300), card('group-member', 100, 250));
        fixtureEdges.splice(0, Infinity);
        const { bindCanvasToolbar } = await import('/src/experiments/konva-canvas/canvas-toolbar.ts');
        bindCanvasToolbar(document.querySelector('.experiment-shell'));
        const { mountSynthetic } = await import('/src/experiments/konva-canvas/test-adapter.ts');
        if (!mountSynthetic()) throw new Error('Standalone alignment fixture did not mount');
      });
      await page.waitForFunction(() => window.Konva?.stages?.[0]?.findOne('#moving') &&
        window.Konva.stages[0].findOne('.topology-alignment-guides'));
      await page.locator(`[data-canvas-tool="${tool}"]`).click();
      await page.evaluate(() => {
        const stage = window.Konva.stages[0];
        stage.scale({ x: .75, y: .75 }); stage.position({ x: 30, y: 25 }); stage.draw();
      });
    }
    const pose = () => page.evaluate(() => window.Konva.stages[0].find('.topology-card').map(card => [card.id(), card.x(), card.y()]));
    const screen = (id, x = 80, y = 32) => page.evaluate(([id, x, y]) => {
      const stage = window.Konva.stages[0], card = stage.findOne(`#${id}`), p = card.getAbsoluteTransform().point({ x, y });
      const rect = stage.getContent().getBoundingClientRect();
      return { x: rect.left + p.x, y: rect.top + p.y };
    }, [id, x, y]);
    const hasInk = () => page.evaluate(() => {
      const canvas = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i]) return true;
      return false;
    });
    const waitNoInk = () => page.waitForFunction(() => {
      const canvas = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
      return true;
    }, undefined, { timeout: 2500 });
    const guidePixel = (world = { x: 182, y: 220 }) => page.evaluate(world => {
      const stage = window.Konva.stages[0], canvas = stage.findOne('.trace-ink').getNativeCanvasElement();
      const point = stage.getAbsoluteTransform().point(world);
      const pixelRatioX = canvas.width / stage.width(), pixelRatioY = canvas.height / stage.height();
      const x = Math.round(point.x * pixelRatioX), y = Math.round(point.y * pixelRatioY), ctx = canvas.getContext('2d');
      let alpha = 0;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= canvas.width || y + dy >= canvas.height) continue;
        alpha = Math.max(alpha, ctx.getImageData(x + dx, y + dy, 1, 1).data[3]);
      }
      return { alpha, x, y, pixelRatioX, pixelRatioY };
    }, world);
    const drag = async ({ id = 'moving', x = 80, y = 32, dx = 77, dy = 194, touch = false } = {}) => {
      const start = await screen(id, x, y);
      const cameraScale = await page.evaluate(() => window.Konva.stages[0].scaleX());
      if (touch) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + dx * cameraScale, y: start.y + dy * cameraScale, id: 1 }] });
        return { start, cdp };
      }
      await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.mouse.move(start.x + dx * cameraScale, start.y + dy * cameraScale, { steps: 6 });
      return { start };
    };
    const release = async ({ cdp }) => {
      if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      else await page.mouse.up();
    };
    const snap = page.locator('[data-snap-to-guides]');
    const setSnap = async enabled => {
      await page.getByRole('button', { name: 'View', exact: true }).click();
      if (enabled) await snap.check(); else await snap.uncheck();
      await page.keyboard.press('Escape');
    };

    // Snap defaults off: nearby references paint guides, but do not move the
    // card. DPR 1 uses Pan/mouse; DPR 2 uses Select/touch.
    await mount(dpr === 1 ? 'pan' : 'select');
    assert.equal(await snap.isChecked(), false, `DPR ${dpr}: snapping defaults off`);
    const original = await pose();
    const active = await drag({ touch: dpr === 2 });
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() > 150);
    await page.waitForFunction(() => {
      const canvas = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i]) return true;
      return false;
    });
    const noSnapPose = await pose();
    assert.deepEqual(noSnapPose.find(([id]) => id === 'moving')?.slice(1), [177, 294], `DPR ${dpr}: hints do not correct movement`);
    assert.ok((await guidePixel()).alpha > 0, `DPR ${dpr}: sample a painted guide pixel at the expected vertical reference`);
    await release(active);
    await waitNoInk();
    assert.equal(await hasInk(), false, `DPR ${dpr}: guide overlay clears on drop`);
    await page.waitForFunction(() => document.querySelector('[data-canvas-undo]').disabled === false);
    await page.locator('[data-canvas-undo]').click();
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() === 100 && window.Konva.stages[0].findOne('#moving').y() === 100);
    assert.deepEqual(await pose(), original, `DPR ${dpr}: Undo restores every stationary reference`);
    assert.equal(await hasInk(), false, `DPR ${dpr}: guide ink clears after Undo`);

    // Escape cancels an in-progress move, clears transient guides and creates
    // no Undo entry.
    const canceled = await drag({ touch: dpr === 2 });
    await page.waitForFunction(() => {
      const canvas = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
      return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((alpha, i) => i % 4 === 3 && alpha > 0);
    });
    assert.equal(await hasInk(), true, `DPR ${dpr}: guide ink is painted before Escape`);
    await page.keyboard.press('Escape');
    await release(canceled);
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() === 100 && window.Konva.stages[0].findOne('#moving').y() === 100);
    assert.equal(await page.locator('[data-canvas-undo]').isDisabled(), true, `DPR ${dpr}: Escape does not create a history entry`);
    await waitNoInk();
    assert.equal(await hasInk(), false, `DPR ${dpr}: canceled guide ink disappears`);

    if (dpr === 1) {
      // Lost pointer capture cancels the gesture rather than committing its
      // visible preview or leaving transient ink behind.
      await drag({ dx: 45, dy: 24 });
      await page.evaluate(() => {
        const host = window.Konva.stages[0].container();
        host.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }));
      });
      await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() === 100 && window.Konva.stages[0].findOne('#moving').y() === 100);
      await page.mouse.up();
      assert.equal(await page.locator('[data-canvas-undo]').isDisabled(), true, 'lost capture does not create a history entry');
      await waitNoInk();
      assert.equal(await hasInk(), false, 'lost capture clears guide ink');
    }

    // A snapped two-axis drag settles on the reference edges, not its raw
    // pointer delta, and leaves every other card fixed. Toggle persists.
    await setSnap(true);
    assert.equal(await snap.isChecked(), true);
    const beforeSnap = await pose();
    const snapped = await drag({ touch: dpr !== 2 });
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() !== 100);
    await release(snapped);
    await page.waitForTimeout(100);
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() === 182 && window.Konva.stages[0].findOne('#moving').y() === 300);
    const afterSnap = await pose();
    assert.deepEqual(afterSnap.filter(([id]) => id !== 'moving'), beforeSnap.filter(([id]) => id !== 'moving'), `DPR ${dpr}: stationary references stay fixed`);
    await waitNoInk();
    assert.equal(await hasInk(), false, `DPR ${dpr}: guide ink is transient after drop`);
    await page.reload();
    await page.evaluate(async () => {
      const { fixtureNodes, fixtureEdges } = await import('/src/experiments/konva-canvas/demo.ts');
      const card = (id, x, y) => ({ id, name: id, x, y, width: 218, ports: [] });
      fixtureNodes.splice(0, Infinity, card('moving', 100, 100), card('stationary-x', 182, 100), card('stationary-y', 100, 300), card('group-member', 100, 250));
      fixtureEdges.splice(0, Infinity);
      const { bindCanvasToolbar } = await import('/src/experiments/konva-canvas/canvas-toolbar.ts');
      bindCanvasToolbar(document.querySelector('.experiment-shell'));
      const { mountSynthetic } = await import('/src/experiments/konva-canvas/test-adapter.ts');
      if (!mountSynthetic()) throw new Error('Standalone alignment reload fixture did not mount');
    });
    await page.waitForFunction(() => window.Konva?.stages?.[0]?.findOne('#moving'));
    assert.equal(await snap.isChecked(), true, `DPR ${dpr}: preference survives reload`);
    await page.evaluate(() => { const stage = window.Konva.stages[0]; stage.scale({ x: 1.5, y: 1.5 }); stage.position({ x: 30, y: 25 }); stage.draw(); });
    await page.locator(`[data-canvas-tool="${dpr === 1 ? 'pan' : 'select'}"]`).click();
    // At 2x camera zoom the same world correction is required; capture remains
    // six CSS pixels rather than scaling with the raster DPR.
    if (dpr === 1) {
      const start = await screen('moving'), scale = await page.evaluate(() => window.Konva.stages[0].scaleX());
      await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.mouse.move(start.x + 68 * scale, start.y + 184 * scale, { steps: 5 });
      const beforeLastSample = await pose();
      const earlier = beforeLastSample.find(([id]) => id === 'moving');
      assert.equal(earlier?.[1], 168, 'intermediate frame has the earlier raw x sample');
      assert.ok(Math.abs(earlier?.[2] - 284) < .01, 'intermediate frame has the earlier raw y sample');
      await page.mouse.move(start.x + 79 * scale, start.y + 198 * scale);
      await page.mouse.up();
    } else {
      const zoomDrag = await drag({ dx: 79, dy: 198, touch: true });
      await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() !== 100);
      await release(zoomDrag);
    }
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#moving').x() === 182 && window.Konva.stages[0].findOne('#moving').y() === 300);

    if (dpr === 1) {
      // Shift-click creates a rigid selection. With snapping disabled the
      // raw delta moves both selected members without changing their spacing.
      await setSnap(false);
      await page.evaluate(() => {
        const stage = window.Konva.stages[0]; stage.scale({ x: .75, y: .75 }); stage.position({ x: 30, y: 25 });
        stage.findOne('#stationary-x').x(600); stage.findOne('#stationary-y').x(600); stage.draw();
      });
      await page.locator('[data-canvas-tool="select"]').click();
      const first = await screen('moving', 80, 95), second = await screen('group-member', 80, 30);
      await page.mouse.click(first.x, first.y);
      await page.keyboard.down('Shift'); await page.mouse.click(second.x, second.y); await page.keyboard.up('Shift');
      const groupBefore = await pose();
      const groupDrag = await drag({ x: 80, y: 95, dx: 77, dy: 194 });
      await release(groupDrag);
      await page.waitForTimeout(100);
      const groupAfter = await pose();
      const moved = ['moving', 'group-member'].map(id => groupAfter.find(([cardId]) => cardId === id));
      const prior = ['moving', 'group-member'].map(id => groupBefore.find(([cardId]) => cardId === id));
      for (const index of [0, 1]) {
        assert.ok(Math.abs((moved[index]?.[1] ?? NaN) - (prior[index]?.[1] ?? NaN) - 77) < .01, `group member ${index} receives the shared x delta`);
        assert.ok(Math.abs((moved[index]?.[2] ?? NaN) - (prior[index]?.[2] ?? NaN) - 194) < .01, `group member ${index} receives the shared y delta`);
      }
      assert.ok(Math.abs((moved[1]?.[2] ?? NaN) - (moved[0]?.[2] ?? NaN) - (prior[1]?.[2] ?? NaN) + (prior[0]?.[2] ?? NaN)) < .01,
        'rigid group spacing is retained');
      assert.deepEqual(groupAfter.filter(([id]) => !['moving', 'group-member'].includes(id)),
        groupBefore.filter(([id]) => !['moving', 'group-member'].includes(id)), 'group movement leaves stationary peers unchanged');
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  process.stdout.write('Chromium: alignment hints, snap off/on, Pan/Select mouse/touch at DPR 1/2, zoom, preference persistence, Escape/Undo and stationary references passed.\n');
} finally {
  await browser?.close();
  await server.close();
}

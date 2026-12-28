import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Group } from 'konva/lib/Group.js';
import type { Stage } from 'konva/lib/Stage.js';
import type { Rect } from 'konva/lib/shapes/Rect.js';
import type { Text } from 'konva/lib/shapes/Text.js';
import { PNG } from 'pngjs';

declare const window: Window & { Konva?: { stages: Stage[] } };

type RGB = readonly number[];
const distance = (a: RGB, b: RGB) => Math.max(...a.map((value, i) => Math.abs(value - b[i]!)));
const blend = (a: RGB, b: RGB, portion: number) => a.map((value, i) => value * (1 - portion) + b[i]! * portion);
const palette = {
  light: { canvas: [233, 237, 242], surface: [255, 255, 255], muted: [224, 224, 224], edge: [135, 148, 164] },
  dark: { canvas: [17, 21, 27], surface: [32, 32, 32], muted: [60, 60, 60], edge: [82, 96, 115] },
};
const lightAccent = [7, 89, 133];
const luminance = (rgb: RGB) => rgb.reduce((total, channel, i) => {
  const s = channel / 255;
  return total + (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i]!;
}, 0);
const contrast = (a: RGB, b: RGB) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

async function appearance(page: Page, options: { theme?: 'light' | 'dark'; detail?: 'full' | 'adaptive'; hideWires?: boolean }) {
  await page.getByRole('button', { name: 'View', exact: true }).click();
  if (options.theme) await page.locator('[data-theme-select]').selectOption(options.theme);
  if (options.detail) {
    const detail = page.locator('[data-node-detail-choice]');
    if (options.detail === 'adaptive') await detail.check();
    else await detail.uncheck();
  }
  if (options.hideWires) await page.locator('[data-wire-visibility-choice][value="hidden"]').check();
  await page.keyboard.press('Escape');
}

async function setCamera(page: Page, name: string, scale: number, offset = .25) {
  await page.evaluate(({ name, scale, offset }) => {
    const stage = window.Konva!.stages[0]!;
    const card = stage.find<Group>('.topology-card').find(card => card.findOne<Text>('Text')?.text() === name)!;
    stage.scale({ x: scale, y: scale });
    // Keep the card clear of the toolbar, including its much larger dark-theme shadow.
    stage.position({ x: 52 + offset - card.x() * scale, y: 194 + offset - card.y() * scale });
  }, { name, scale, offset });
  await expect(page.locator('.diagram')).toHaveAttribute('data-grid-opacity', scale <= .1 ? '0' : /^(?!0$).+/);
}

async function screenshot(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const stage = await page.evaluate(() => {
    const s = window.Konva!.stages[0]!;
    const content = s.getContent().getBoundingClientRect();
    return { dpr: window.devicePixelRatio, x: content.x, y: content.y, scale: s.scaleX(), position: s.position(),
      cards: s.find<Group>('.topology-card').map(card => {
        const [body, header] = card.find<Rect>('Rect');
        const p = card.getAbsolutePosition();
        return { name: card.findOne<Text>('Text')!.text(), x: p.x, y: p.y, w: body!.width() * s.scaleX(), h: body!.height() * s.scaleY(),
          headerHeight: header!.height() * s.scaleY(), hitWidth: body!.strokeWidth(), statusVisible: card.findOne<Text>('.topology-card-status')!.isVisible() };
      }) };
  });
  const png = PNG.sync.read(await page.screenshot({ scale: 'device', animations: 'disabled' }));
  // Convert the viewport CSS point once, after adding the stage origin. The
  // epsilon only absorbs transform roundoff at an exact device-pixel boundary.
  const device = (css: number) => Math.floor(css * stage.dpr + 1e-8);
  const pixel = (x: number, y: number) => {
    const col = device(x), row = device(y);
    if (col < 0 || col >= png.width || row < 0 || row >= png.height) throw new Error(`Pixel probe outside screenshot: ${x}, ${y}`);
    const start = (png.width * row + col) * 4;
    return Array.from(png.data.subarray(start, start + 3));
  };
  const at = (x: number, y: number) => pixel(stage.x + x, stage.y + y);
  const card = (name: string) => {
    const c = stage.cards.find(c => c.name === name)!;
    const probe = (y: number) => at(c.x + c.w * .5, c.y + y);
    // Sample just below the divider, above the ports and bottom-center resize grip.
    return { ...c, probe, get belowHeader() { return probe(c.headerHeight + 12 * stage.scale); },
      click: { x: stage.x + c.x + c.w * .5, y: stage.y + c.y + c.h * .6 } };
  };
  // Left of the fixture, below the chrome, and clear of the CSS grid dots.
  return { ...stage, pixel, at, card, canvas: at(28, 186) };
}

async function cardTextInk(page: Page, name: string) {
  return page.evaluate(name => {
    const stage = window.Konva!.stages[0]!;
    const card = stage.find<Group>('.topology-card').find(card => card.findOne<Text>('Text')?.text() === name)!;
    const probe = document.createElement('canvas').getContext('2d')!;
    const sample = (label: Text) => {
      // Measure the configured ink at full coverage, not a glyph's antialiased fringe.
      probe.fillStyle = label.fill();
      probe.fillRect(0, 0, 1, 1);
      return { id: label._id, text: label.text(), rgb: Array.from(probe.getImageData(0, 0, 1, 1).data.slice(0, 3)) };
    };
    return { title: sample(card.findOne<Text>('Text')!), status: sample(card.findOne<Text>('.topology-card-status')!),
      ports: card.find<Text>('.topology-port-label').filter(label => label.isVisible()).map(sample) };
  }, name);
}

test.describe('composited visibility', () => {
  for (const dpr of [1, 2]) {
    test.describe(`DPR ${dpr}`, () => {
      test.use({ deviceScaleFactor: dpr });

      test('actual overview strip and gap survive zoom, Full detail and fractional pan', async ({ page }) => {
        await page.goto('/topology-canvas.html?source=synthetic');
        await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
        const name = 'Schedule';
        for (const theme of ['light', 'dark'] as const) {
          const { canvas, surface, edge } = palette[theme];
          await appearance(page, { theme, detail: 'adaptive' });
          for (const scale of [.05, .1, .25, .5, .75, 1, 1.25]) {
            await setCamera(page, name, scale, .75);
            const image = await screenshot(page);
            const card = image.card(name);
            expect(image.dpr).toBe(dpr);
            expect(image.scale).toBe(scale);
            expect(image.canvas, `${theme} ${scale} empty canvas`).toEqual(canvas);
            expect(card.belowHeader, `${theme} ${scale} body`).toEqual(surface);
            expect(distance(card.probe(.125), image.canvas), `${theme} ${scale} fractional edge`).toBeGreaterThan(15);
            if (scale <= .25) {
              // At phase .75, this device pixel lies wholly between the inset edge and the end of the strip at either DPR.
              expect(card.probe(1.8), `${theme} ${scale} overview strip`).toEqual(surface);
            }
          }
          await appearance(page, { detail: 'full' });
          await setCamera(page, name, 1, 0);
          const full = await screenshot(page);
          const card = full.card(name);
          expect(distance(card.probe(.5 / dpr), edge)).toBeLessThanOrEqual(1);
          expect(card.probe(4.5)).toEqual(surface);
          expect(distance(card.probe(-.5 / dpr), canvas)).toBeLessThanOrEqual(8); // Shadow is allowed; no world stroke outside the silhouette.
          await setCamera(page, name, .1, .75);
          const smallFull = (await screenshot(page)).card(name);
          expect(smallFull.statusVisible, 'Full detail retains the status even at 10%').toBe(true);
          expect(smallFull.probe(4), `${theme} 10% Full header`).toEqual(surface);
          expect(smallFull.belowHeader, `${theme} 10% Full body`).toEqual(surface);
        }

        const small = await screenshot(page);
        const c = small.card(name);
        const gap = { x: c.x - 1.25, y: c.y + c.h * .8 };
        expect(distance(small.at(gap.x, gap.y), small.canvas)).toBeLessThanOrEqual(2);
        expect(await page.evaluate(point => window.Konva!.stages[0]!.getIntersection(point)?.id() ?? null, gap)).toBeNull();
        await page.mouse.move(small.x + gap.x, small.y + gap.y);
        await page.mouse.down();
        await page.mouse.move(small.x + gap.x + 27, small.y + gap.y + 16, { steps: 3 });
        await page.mouse.up();
        expect((await screenshot(page)).position).not.toEqual(small.position);
        await expect(page.locator('.diagram')).toHaveAttribute('data-grid-opacity', '0');
      });
    });
  }

  test('neutral edge pixels blend across 30% and refresh at the same zoom after a theme change', async ({ page }) => {
    await page.goto('/topology-canvas.html?source=synthetic');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
    const name = 'Schedule';
    await appearance(page, { theme: 'light' });
    await setCamera(page, name, .29, 0);
    expect(distance((await screenshot(page)).card(name).probe(.5), [117, 132, 149])).toBeLessThanOrEqual(1);
    await setCamera(page, name, .31, 0);
    expect(distance((await screenshot(page)).card(name).probe(.5), [123, 137, 154])).toBeLessThanOrEqual(1);
    await appearance(page, { theme: 'dark' });
    const dark = await screenshot(page);
    expect(dark.scale).toBe(.31);
    expect(distance(dark.card(name).probe(.5), [97, 112, 132])).toBeLessThanOrEqual(1);
  });

  test('neutral header and body fills match the palette at adaptive 24% and 1× zoom', async ({ page }) => {
    await page.route(/\/REST(?:\/|$)|\/nodes\//, route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Muted: {} } } });
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: Object.fromEntries(Array.from({ length: 36 }, (_, i) => [`Alias ${i}`, { node: 'Muted', action: `Input ${i}` }])), events: {} } });
      if (pathname === '/nodes/Muted/REST/remote') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: [] });
    });
    await page.goto('/topology-canvas.html?source=local&rememberedMap=off');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find<Group>('.topology-card').some(card =>
      card.findOne<Text>('.topology-card-status')?.text() === 'Unreachable'));

    for (const theme of ['light', 'dark'] as const) {
      const { surface, muted } = palette[theme];
      await appearance(page, { theme, detail: 'adaptive' });
      for (const scale of [.24, 1]) {
        // The adaptive header at 24% is a ~1.6 CSS px strip after its inset edge, not the full-size header.
        const headerY = scale === .24 ? 1.8 : 4.5;
        const offset = scale === .24 ? .75 : 0;
        await setCamera(page, 'Muted', scale, offset);
        const card = (await screenshot(page)).card('Muted');
        expect(card.statusVisible).toBe(scale === 1);
        expect(card.probe(headerY), `${theme} ${scale} muted header`).toEqual(muted);
        expect(card.belowHeader, `${theme} ${scale} muted body`).toEqual(muted);
        await setCamera(page, 'Owner', scale, offset);
        const ordinary = (await screenshot(page)).card('Owner');
        expect(ordinary.probe(headerY), `${theme} ${scale} ordinary header`).toEqual(surface);
        expect(ordinary.belowHeader, `${theme} ${scale} ordinary body`).toEqual(surface);
        if (scale === 1) {
          const text = await cardTextInk(page, 'Muted');
          expect(contrast(text.title.rgb, card.probe(headerY)), `${theme} muted title`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(text.status.rgb, card.probe(headerY)), `${theme} muted status`).toBeGreaterThanOrEqual(4.5);
          expect(text.ports.length).toBeGreaterThan(0);
          for (const port of text.ports) {
            expect(contrast(port.rgb, card.belowHeader), `${theme} muted ${port.text}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  test('ordinary and muted card text meets 4.5:1 through mounting, evidence, theme and row paging', async ({ page }) => {
    await page.goto('/topology-canvas.html?source=synthetic');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
    await setCamera(page, 'Schedule', 1, 0);
    const synthetic = await cardTextInk(page, 'Schedule');
    const syntheticCard = (await screenshot(page)).card('Schedule');
    expect(synthetic.status.text).toBe('Online');
    expect(contrast(synthetic.status.rgb, syntheticCard.probe(4.5))).toBeGreaterThanOrEqual(4.5);

    const actions = Object.fromEntries(Array.from({ length: 36 }, (_, i) => [`Alias ${i}`, { node: 'Muted', action: `Input ${i}` }]));
    await page.route(/\/REST(?:\/|$)|\/nodes\//, route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Muted: {} } } });
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions, events: {} } });
      if (pathname === '/nodes/Muted/REST/remote') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: [] });
    });
    await page.goto('/topology-canvas.html?source=local&rememberedMap=off');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find<Group>('.topology-card').some(card =>
      card.findOne<Text>('.topology-card-status')?.text() === 'Unreachable' && card.find('.topology-port-label').length > 0));
    const check = async (name: string) => {
      const text = await cardTextInk(page, name);
      const card = (await screenshot(page)).card(name);
      expect(contrast(text.title.rgb, card.probe(4.5)), `${name} title`).toBeGreaterThanOrEqual(4.5);
      if (text.status.text) expect(contrast(text.status.rgb, card.probe(4.5)), `${name} status`).toBeGreaterThanOrEqual(4.5);
      expect(text.ports.length).toBeGreaterThan(0);
      for (const port of text.ports) expect(contrast(port.rgb, card.belowHeader), `${name} ${port.text}`).toBeGreaterThanOrEqual(4.5);
      return text.ports[0]!;
    };
    for (const theme of ['light', 'dark'] as const) {
      await appearance(page, { theme, detail: 'full' });
      await setCamera(page, 'Owner', 1, 0);
      await check('Owner');
      await setCamera(page, 'Muted', 1, 0);
      await check('Muted');
    }
    const before = await check('Muted');
    const target = await page.evaluate(() => {
      const stage = window.Konva!.stages[0]!;
      const card = stage.find<Group>('.topology-card').find(card => card.findOne<Text>('Text')?.text() === 'Muted')!;
      const hit = card.find<Rect>('.overflow-page-hit').find(rect => rect.isVisible())!;
      const point = hit.getAbsoluteTransform().point({ x: hit.width() / 2, y: hit.height() / 2 });
      const box = stage.getContent().getBoundingClientRect();
      return { x: box.x + point.x, y: box.y + point.y };
    });
    await page.mouse.click(target.x, target.y);
    const after = await check('Muted');
    expect(after.text).not.toBe(before.text);
    expect(after.id).toBe(before.id);
    expect(after.rgb).toEqual(before.rgb);
  });

  test('forced colours blend actual ordinary and muted pixels with the user palette', async ({ page }) => {
    await page.route(/\/REST(?:\/|$)|\/nodes\//, route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Muted: {} } } });
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: { Operate: { node: 'Owner', action: 'Input' } }, events: {} } });
      if (pathname === '/nodes/Muted/REST/remote') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: [] });
    });
    await page.goto('/topology-canvas.html?source=local&rememberedMap=off');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find<Group>('.topology-card').some(card =>
      card.find<Text>('Text').some(label => label.text() === 'Unreachable')));
    await appearance(page, { theme: 'light' });
    await setCamera(page, 'Owner', 1, 0);
    let normal = await screenshot(page);
    expect(normal.card('Owner').belowHeader).toEqual([255, 255, 255]);
    await setCamera(page, 'Muted', 1, 0);
    normal = await screenshot(page);
    expect(normal.card('Muted').belowHeader).toEqual([224, 224, 224]);
    await page.emulateMedia({ forcedColors: 'active' });
    // Render independent system swatches so the assertions work with any user palette.
    await page.evaluate(() => {
      for (const [i, color] of ['Canvas', 'CanvasText', 'Highlight'].entries()) {
        const swatch = document.createElement('div');
        swatch.style.cssText = `position:fixed;z-index:9999;top:1px;left:${1 + i * 8}px;width:6px;height:6px;forced-color-adjust:none;background:${color}`;
        document.body.append(swatch);
      }
    });
    await setCamera(page, 'Owner', 1, 0);
    await expect.poll(async () => {
      const image = await screenshot(page);
      return distance(image.card('Owner').belowHeader, blend(image.pixel(3, 3), image.pixel(11, 3), .06));
    }).toBeLessThanOrEqual(2);
    let image = await screenshot(page);
    const bg = image.pixel(3, 3), text = image.pixel(11, 3), highlight = image.pixel(19, 3);
    expect(image.canvas).toEqual(bg);
    const owner = image.card('Owner');
    expect(distance(owner.belowHeader, bg)).toBeGreaterThan(5);
    expect(contrast(owner.probe(.5), bg)).toBeGreaterThanOrEqual(3);
    await setCamera(page, 'Muted', 1, 0);
    const muted = (await screenshot(page)).card('Muted');
    expect(distance(muted.belowHeader, blend(bg, text, .14))).toBeLessThanOrEqual(2);
    expect(distance(muted.belowHeader, owner.belowHeader)).toBeGreaterThan(5);
    const mutedStatus = (await cardTextInk(page, 'Muted')).status.rgb;
    expect(mutedStatus).toEqual(text);
    expect(contrast(mutedStatus, muted.probe(2.5))).toBeGreaterThanOrEqual(4.5);
    await setCamera(page, 'Owner', 1, 0);
    await page.mouse.click(owner.click.x, owner.click.y);
    image = await screenshot(page);
    expect(distance(image.card('Owner').probe(.5), highlight)).toBeLessThanOrEqual(8);
  });

  test('active-only and group accents are visible without growing the subpixel silhouette or changing its hit', async ({ page }) => {
    await page.goto('/topology-canvas.html?source=synthetic');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
    await appearance(page, { detail: 'full', hideWires: true });
    await setCamera(page, 'Schedule', 1, 0);
    let image = await screenshot(page);
    const initial = image.card('Schedule');
    const hitAcrossTop = () => page.evaluate(({ x, y }) => [.5, -.75].map(delta =>
      window.Konva!.stages[0]!.getIntersection({ x, y: y + delta })?.findAncestor('.topology-card')?.id() ?? null),
    { x: initial.x + initial.w / 2, y: initial.y });
    expect(initial.probe(.5)).toEqual(palette.light.edge);
    expect(initial.hitWidth).toBe(1);
    expect(await hitAcrossTop()).toEqual(['schedule', null]);
    await page.mouse.click(initial.click.x, initial.click.y);
    image = await screenshot(page);
    expect(image.card('Schedule').probe(1.5)).toEqual(lightAccent);
    expect(distance(image.card('Schedule').probe(4.5), blend(palette.light.surface, lightAccent, .08))).toBeLessThanOrEqual(1);
    expect(image.card('Schedule').belowHeader).toEqual(palette.light.surface);
    expect(image.card('Schedule').hitWidth).toBe(initial.hitWidth);
    expect(await hitAcrossTop()).toEqual(['schedule', null]);
    expect(image.card('Room Controller').hitWidth).toBe(1);
    await setCamera(page, 'Room Controller', 1, 0);
    const next = (await screenshot(page)).card('Room Controller').click;
    await page.mouse.click(next.x, next.y);
    await setCamera(page, 'Schedule', 1, 0);
    // A different inspected card leaves Schedule quiet, not active or uninspected.
    expect((await screenshot(page)).card('Schedule').probe(.5)).toEqual([142, 147, 153]);

    // At 0.5%, neighbouring cards can share the immediately adjacent device
    // pixels and legitimately change colour on inspection. Isolate the tile
    // before both captures; leave its own rendering and hit canvas intact.
    await page.reload();
    await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
    await appearance(page, { detail: 'adaptive', hideWires: true });
    await page.evaluate(() => {
      for (const card of window.Konva!.stages[0]!.find<Group>('.topology-card')) {
        if (card.id() !== 'schedule') card.hide();
      }
    });
    await page.getByRole('button', { name: 'Select tool' }).click();
    await setCamera(page, 'Schedule', .005);
    const ordinary = await screenshot(page);
    await setCamera(page, 'Schedule', 1, 0);
    image = await screenshot(page);
    const click = image.card('Schedule').click;
    await page.mouse.click(click.x, click.y);
    await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
    await setCamera(page, 'Schedule', .005);
    const selected = await screenshot(page);
    const c = selected.card('Schedule'); // Smaller than the nominal group stroke in both dimensions.
    expect(c.w).toBeLessThan(2);
    expect(c.h).toBeLessThan(1);
    expect(distance(selected.at(c.x + c.w / 2, c.y + c.h / 2), ordinary.at(c.x + c.w / 2, c.y + c.h / 2))).toBeGreaterThan(3);
    const x = selected.x + c.x, y = selected.y + c.y;
    const { dpr } = selected;
    const left = Math.floor(x * dpr), right = Math.ceil((x + c.w) * dpr);
    const top = Math.floor(y * dpr), bottom = Math.ceil((y + c.h) * dpr);
    for (let row = top - 1; row <= bottom; row++) {
      for (let col = left - 1; col <= right; col++) {
        if (row >= top && row < bottom && col >= left && col < right) continue; // Pixel intersects the tile.
        const px = (col + .5) / dpr, py = (row + .5) / dpr;
        expect(selected.pixel(px, py), `no ink added in exterior device pixel (${col}, ${row})`).toEqual(ordinary.pixel(px, py));
      }
    }
    expect(await page.evaluate(() => window.Konva!.stages[0]!.findOne<Rect>('.selection-outline')?.listening())).toBe(false);
  });
});

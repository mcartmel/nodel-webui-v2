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
    stage.position({ x: 52 + offset - card.x() * scale, y: 54 + offset - card.y() * scale });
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
        const body = card.findOne<Rect>('Rect')!;
        const p = card.getAbsolutePosition();
        return { name: card.findOne<Text>('Text')!.text(), x: p.x, y: p.y, w: body.width() * s.scaleX(), h: body.height() * s.scaleY(), hitWidth: body.strokeWidth() };
      }) };
  });
  const png = PNG.sync.read(await page.screenshot({ scale: 'device', animations: 'disabled' }));
  const pixel = (x: number, y: number) => {
    const start = (png.width * Math.floor(y * stage.dpr) + Math.floor(x * stage.dpr)) * 4;
    return Array.from(png.data.subarray(start, start + 3));
  };
  const at = (x: number, y: number) => pixel(stage.x + x, stage.y + y);
  const card = (name: string) => {
    const c = stage.cards.find(c => c.name === name)!;
    return { ...c, probe: (y: number) => at(c.x + c.w * .5, c.y + y),
      belowHeader: at(c.x + c.w * .5, c.y + c.h * .8), click: { x: stage.x + c.x + c.w * .5, y: stage.y + c.y + c.h * .6 } };
  };
  return { ...stage, pixel, at, card, canvas: at(30, 36) };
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
          await appearance(page, { theme, detail: 'adaptive' });
          for (const scale of [.05, .1, .25, .5, .75, 1, 1.25]) {
            await setCamera(page, name, scale);
            const image = await screenshot(page);
            const card = image.card(name);
            expect(image.scale).toBe(scale);
            expect(distance(image.canvas, theme === 'light' ? [233, 237, 242] : [17, 21, 27])).toBeLessThanOrEqual(1);
            expect(distance(card.belowHeader, theme === 'light' ? [255, 255, 255] : [39, 39, 42]),
              `${theme} ${scale} interior ${card.belowHeader.join(', ')}`).toBeLessThanOrEqual(1);
            expect(distance(card.probe(.25), image.canvas)).toBeGreaterThan(15);
            if (scale <= .25) {
              const strip = card.probe(2);
              expect(distance(strip, theme === 'light' ? [238, 242, 247] : [54, 63, 76])).toBeLessThanOrEqual(6);
              expect(distance(strip, card.belowHeader)).toBeGreaterThan(9);
            }
          }
          await appearance(page, { detail: 'full' });
          await setCamera(page, name, 1, 0);
          const full = await screenshot(page);
          const card = full.card(name);
          expect(distance(card.probe(.5), theme === 'light' ? [135, 148, 164] : [82, 96, 115])).toBeLessThanOrEqual(1);
          expect(distance(card.probe(4.5), theme === 'light' ? [238, 242, 247] : [54, 63, 76])).toBeLessThanOrEqual(1);
          expect(distance(card.probe(-.5), full.canvas)).toBeLessThanOrEqual(8); // No world stroke outside the silhouette.
          await setCamera(page, name, .1);
          const smallFull = await screenshot(page);
          expect(distance(smallFull.card(name).probe(4), smallFull.card(name).belowHeader)).toBeGreaterThan(9);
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
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions } });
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
      if (pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: {} });
      if (pathname === '/nodes/Muted/REST/remote') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: [] });
    });
    await page.goto('/topology-canvas.html?source=local&rememberedMap=off');
    await page.waitForFunction(() => window.Konva?.stages[0]?.find<Group>('.topology-card').some(card =>
      card.find<Text>('Text').some(label => label.text() === 'Unreachable')));
    await appearance(page, { theme: 'light' });
    await setCamera(page, 'Owner', .1, 0);
    const normal = await screenshot(page);
    expect(normal.card('Owner').belowHeader).toEqual([255, 255, 255]);
    expect(normal.card('Muted').belowHeader).toEqual([241, 244, 247]);
    await page.emulateMedia({ forcedColors: 'active' });
    // Render independent system swatches so the assertions work with any user palette.
    await page.evaluate(() => {
      for (const [i, color] of ['Canvas', 'CanvasText', 'Highlight'].entries()) {
        const swatch = document.createElement('div');
        swatch.style.cssText = `position:fixed;z-index:9999;top:1px;left:${1 + i * 8}px;width:6px;height:6px;forced-color-adjust:none;background:${color}`;
        document.body.append(swatch);
      }
    });
    await expect.poll(async () => {
      const image = await screenshot(page);
      return distance(image.card('Owner').belowHeader, blend(image.pixel(3, 3), image.pixel(11, 3), .06));
    }).toBeLessThanOrEqual(2);
    let image = await screenshot(page);
    const bg = image.pixel(3, 3), text = image.pixel(11, 3), highlight = image.pixel(19, 3);
    expect(image.canvas).toEqual(bg);
    const owner = image.card('Owner'), muted = image.card('Muted');
    expect(distance(muted.belowHeader, blend(bg, text, .14))).toBeLessThanOrEqual(2);
    expect(distance(owner.belowHeader, bg)).toBeGreaterThan(5);
    expect(distance(muted.belowHeader, owner.belowHeader)).toBeGreaterThan(5);
    expect(contrast(owner.probe(.5), bg)).toBeGreaterThanOrEqual(3);
    const mutedStatus = (await cardTextInk(page, 'Muted')).status.rgb;
    expect(mutedStatus).toEqual(text);
    expect(contrast(mutedStatus, muted.probe(2.5))).toBeGreaterThanOrEqual(4.5);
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
    await page.mouse.click(initial.click.x, initial.click.y);
    image = await screenshot(page);
    expect(image.card('Schedule').probe(1.5)).toEqual([40, 115, 200]);
    expect(image.card('Schedule').hitWidth).toBe(2.2);
    expect(image.card('Room Controller').hitWidth).toBe(1);
    await setCamera(page, 'Room Controller', 1, 0);
    const next = (await screenshot(page)).card('Room Controller').click;
    await page.mouse.click(next.x, next.y);
    await setCamera(page, 'Schedule', 1, 0);
    expect((await screenshot(page)).card('Schedule').probe(.5)).toEqual([135, 148, 164]);

    // Reset the inspected subject so no neighbouring active edge changes in the comparison.
    await page.reload();
    await page.waitForFunction(() => window.Konva?.stages[0]?.find('.topology-card').length === 9);
    await appearance(page, { detail: 'adaptive' });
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
    for (const [px, py] of [[Math.floor(x) - 1, y + .5], [Math.ceil(x + c.w), y + .5],
      [x + .5, Math.floor(y) - 1], [x + .5, Math.ceil(y + c.h)]] as const) {
      expect(selected.pixel(px, py), `no ink added outside the tile at ${px}, ${py}`).toEqual(ordinary.at(px - selected.x, py - selected.y));
    }
    expect(await page.evaluate(() => window.Konva!.stages[0]!.findOne<Rect>('.selection-outline')?.listening())).toBe(false);
  });
});

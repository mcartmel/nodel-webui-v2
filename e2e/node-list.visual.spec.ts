import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const nodes = {
  brightsign: { name: 'Brightsign' },
  example1: { name: 'Example 1' },
  example2: { name: 'Example 2' },
  example3: { name: 'Example 3' },
  frontend: { name: 'Example Frontend' },
  projector: { name: 'Projector Control' }
};

const networkNodes = [
  { address: 'http://alpha.test:8085/nodes/Alpha/', host: 'alpha.test:8085', name: 'Alpha Display', node: 'Alpha' },
  { address: 'http://beta.test:8085/nodes/Beta/', host: 'beta.test:8085', name: 'Beta Display', node: 'Beta' },
  { address: 'http://gamma.test:8085/nodes/Gamma/', host: 'gamma.test:8085', name: 'Gamma Display', node: 'Gamma' }
];

function isDesktopThemeProject(testInfo: TestInfo) {
  return testInfo.project.name === 'chromium-light-desktop' || testInfo.project.name === 'chromium-dark-desktop';
}

function isForcedColoursProject(testInfo: TestInfo) {
  return testInfo.project.name === 'chromium-forced-colors';
}

async function directoryNameUnderline(page: Page, name: Locator) {
  const supportsFineHover = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
  await expect(name).toHaveCSS('text-decoration-line', supportsFineHover ? 'none' : 'underline');
  return supportsFineHover;
}

async function setMediaFeature(page: Page, name: string, value: string) {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
}

async function waitForNodeList(page: Page, scope: 'local' | 'network', count: number) {
  const list = page.locator(`nodel-node-list[scope="${scope}"] .nodel-node-list-items`);
  await expect(list).toBeVisible();
  await expect(list.locator(':scope > li > a.nodel-node-list-item')).toHaveCount(count);
  await page.evaluate(async () => {
    await document.fonts?.ready;
  });
  return list;
}

async function expectCountBelowControls(page: Page, scope: 'local' | 'network', count: string) {
  const component = page.locator(`nodel-node-list[scope="${scope}"]`);
  const total = component.locator('.nodel-node-list-total');
  await expect(total).toHaveText(count);
  const controlsBox = (await component.locator('.nodel-node-list-controls').boundingBox())!;
  const totalBox = (await total.boundingBox())!;
  expect(totalBox.y).toBeGreaterThanOrEqual(controlsBox.y + controlsBox.height);
  expect(totalBox.x).toBeCloseTo(controlsBox.x, 1);
}

async function expectNetworkRowGeometry(row: Locator) {
  const geometry = await row.evaluate((element) => {
    const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    const icon = rect('nodel-host-icon');
    const name = rect('.nodel-node-list-name');
    const host = rect('.nodel-node-list-host');
    const label = rect('.nodel-node-list-label');
    const center = (box: DOMRect) => (box.top + box.bottom) / 2;
    return { height: bounds.height, iconWidth: icon.width, gap: name.left - icon.right,
      stack: host.top - name.bottom, alignment: Math.abs(name.left - host.left),
      iconOffset: Math.abs(center(bounds) - center(icon)), labelOffset: Math.abs(center(bounds) - center(label)) };
  });
  expect(geometry.height).toBeGreaterThanOrEqual(44);
  expect(geometry.iconWidth).toBeGreaterThan(0);
  expect(geometry.gap).toBeGreaterThan(0);
  expect(geometry.stack).toBeGreaterThanOrEqual(-0.5);
  for (const offset of [geometry.alignment, geometry.iconOffset, geometry.labelOffset]) expect(offset).toBeLessThanOrEqual(1);
}

async function expectLocalNameOpticalCenter(row: Locator) {
  const geometry = await row.evaluate((element) => {
    const rowBox = element.getBoundingClientRect();
    const name = element.querySelector('.nodel-node-list-name')!;
    const nameBox = name.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(name);
    const text = [...range.getClientRects()].reduce((bounds, rect) => ({
      bottom: Math.max(bounds.bottom, rect.bottom),
      top: Math.min(bounds.top, rect.top)
    }), { bottom: Number.NEGATIVE_INFINITY, top: Number.POSITIVE_INFINITY });
      const style = getComputedStyle(name);
      const lineHeight = Number.parseFloat(style.lineHeight);
      return {
        boxOffset: (nameBox.top + nameBox.bottom - rowBox.top - rowBox.bottom) / 2,
        lineBoxOffset: (nameBox.top + nameBox.bottom - rowBox.top - rowBox.bottom) / 2,
      textOffset: (text.top + text.bottom - rowBox.top - rowBox.bottom) / 2,
      lineHeight,
      textHeight: text.bottom - text.top
    };
  });
  expect(geometry.boxOffset).toBeCloseTo(-1, 0);
  expect(geometry.lineBoxOffset).toBeCloseTo(-1, 0);
  // Font ascent/descent leaves glyph ink optically above the CSS line-box center.
  expect(geometry.textOffset).toBeLessThan(geometry.lineBoxOffset);
  expect(geometry.textHeight).toBeLessThan(geometry.lineHeight);
}

async function openLocalNodeList(page: Page) {
  await page.route('**/REST', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ nodes })
  }));
  await page.goto('/nodes.html#Locals', { waitUntil: 'domcontentloaded' });
  return waitForNodeList(page, 'local', Object.keys(nodes).length);
}

async function openNetworkNodeList(page: Page) {
  await page.route('**/REST/nodeURLs', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(networkNodes)
  }));
  await page.route('http://alpha.test:8085/REST', (route) => route.fulfill({ status: 200, body: '{}' }));
  await page.route('http://beta.test:8085/REST', (route) => route.abort('failed'));
  await page.route('http://gamma.test:8085/REST', (route) => route.fulfill({ status: 200, body: '{}' }));
  await page.goto('/nodes.html#Network', { waitUntil: 'domcontentloaded' });
  return waitForNodeList(page, 'network', networkNodes.length);
}

async function setLocalHostText(page: Page, host: string) {
  await page.locator('nodel-node-list[scope="local"]').evaluate((element, value) => {
    const state = (element as HTMLElement & { state: { localHost: string } }).state;
    const jq = (window as unknown as { $: { observable(target: object): { setProperty(name: string, value: string): void } } }).$;
    jq.observable(state).setProperty('localHost', ` on ${value}`);
  }, host);
}

async function setNetworkRowText(page: Page, rowIndex: number, name: string, host: string) {
  await page.locator('nodel-node-list[scope="network"]').evaluate((element, values) => {
    const state = (element as HTMLElement & { state: { lst: Array<{ name: string; host: string }> } }).state;
    const row = state.lst[values.rowIndex];
    if (!row) throw new Error(`Missing network row ${values.rowIndex}.`);
    const jq = (window as unknown as { $: { observable(target: object): { setProperty(name: string, value: string): void } } }).$;
    jq.observable(row).setProperty('name', values.name);
    jq.observable(row).setProperty('host', values.host);
  }, { rowIndex, name, host });
}

async function openNodeDrawer(page: Page) {
  await page.route('**/nodel.html', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<head>', '<head><base href="/">');
    await route.fulfill({ response, body });
  });
  await page.addInitScript(() => {
    if (window.location.pathname === '/nodel.html') {
      window.history.replaceState({}, '', '/nodes/GroupedListReview/');
    }
  });
  await page.route('**/REST/', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ name: 'Grouped List Review' })
  }));
  await page.route('**/REST/files', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify([
      { path: 'content/control.html' },
      { path: 'content/overview.xml' },
      { path: 'script.py' }
    ])
  }));
  await page.goto('/nodel.html', { waitUntil: 'domcontentloaded' });
  await disableAnimations(page);
  await page.locator('[data-node-menu-open]').click();
  const drawer = page.locator('.nodel-node-menu-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('[data-node-menu-custom-ui-list] > li')).toHaveCount(2);
  await expect(drawer.locator('[data-node-menu-reference-list] > li')).toHaveCount(3);
  await page.evaluate(async () => {
    await document.fonts?.ready;
  });
  return drawer;
}

async function disableAnimations(page: Page) {
  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }' });
}

async function tabTo(page: Page, target: Locator, maxTabs = 30) {
  await target.waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let index = 0; index < maxTabs; index += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => document.activeElement === element)) {
      return;
    }
  }
  throw new Error('Could not reach grouped list row through keyboard navigation.');
}

async function expectContainedFocus(row: Locator, list: Locator) {
  const focus = await row.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      boxShadow: style.boxShadow,
      outlineColor: style.outlineColor,
      outlineOffset: Number.parseFloat(style.outlineOffset),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth)
    };
  });
  const visibleOutline = focus.outlineStyle !== 'none'
    && focus.outlineWidth > 0
    && focus.outlineColor !== 'transparent'
    && focus.outlineColor !== 'rgba(0, 0, 0, 0)';
  expect(focus.boxShadow !== 'none' || visibleOutline).toBe(true);

  const rowBox = await row.boundingBox();
  const listBox = await list.boundingBox();
  expect(rowBox).not.toBeNull();
  expect(listBox).not.toBeNull();
  expect(rowBox!.x).toBeGreaterThanOrEqual(listBox!.x);
  expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(listBox!.x + listBox!.width);
}

function parseRgb(value: string) {
  const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
  if (channels.length !== 3) {
    throw new Error(`Expected RGB colour, received ${value}`);
  }
  return channels;
}

function alpha(value: string) {
  return Number(value.match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/)?.[1] ?? 1);
}

function composite(foreground: number[], background: number[], opacity: number) {
  return foreground.map((channel, index) => Math.round(channel * opacity + (background[index] ?? 0) * (1 - opacity)));
}

function luminance(channels: number[]) {
  const values = channels.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
   const [red, green, blue] = values;
   if (red === undefined || green === undefined || blue === undefined) {
     throw new Error('Expected three luminance channels.');
   }
   return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(left: number[], right: number[]) {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);
  const lighter = values[0];
  const darker = values[1];
  if (lighter === undefined || darker === undefined) {
    throw new Error('Expected two luminance values.');
  }
  return (lighter + 0.05) / (darker + 0.05);
}

test.describe('flat node directories', () => {
  test('renders a flat local directory with actual host count and separators', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced colours uses focused assertions rather than screenshots.');
    const list = await openLocalNodeList(page);
    await disableAnimations(page);

    const rows = list.locator(':scope > li > .nodel-node-list-item');
    const metrics = await rows.evaluateAll((elements) => elements.map((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderRadius: style.borderRadius,
        borderWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
        height: rect.height
      };
    }));
    const entries = await list.locator(':scope > li').evaluateAll((elements) => elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { bottom: rect.bottom, top: rect.top };
    }));
    expect(metrics.every((row) => row.height >= 44)).toBe(true);
    expect(metrics.every((row) => row.backgroundColor === 'rgba(0, 0, 0, 0)' && row.backgroundImage === 'none')).toBe(true);
    expect(metrics.every((row) => row.borderWidth === '0px' && row.borderRadius === '0px' && row.boxShadow === 'none')).toBe(true);
    expect(entries.slice(1).every((entry, index) => {
      const previous = entries[index];
      return previous !== undefined && Math.abs(previous.bottom - entry.top) < 0.5;
    })).toBe(true);
    await expect(list.locator(':scope > li').first()).toHaveCSS('border-top-width', '0px');
    await expect(list.locator(':scope > li + li').first()).toHaveCSS('border-top-width', '1px');
    const separator = await list.locator(':scope > li + li').first().evaluate((element) => getComputedStyle(element).borderTopColor);
    const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const dividerContrast = contrast(composite(parseRgb(separator), parseRgb(canvas), alpha(separator)), parseRgb(canvas));
    expect(dividerContrast).toBeGreaterThanOrEqual(1.3);
    expect(dividerContrast).toBeLessThanOrEqual(2.1);
    const names = list.locator('.nodel-node-list-name');
    await expect(names).toHaveCount(Object.keys(nodes).length);
    const fineHover = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
    expect(await names.evaluateAll((elements, desktopPointer) => elements.every((element) => getComputedStyle(element).textDecorationLine === (desktopPointer ? 'none' : 'underline')), fineHover)).toBe(true);
    expect(await list.locator('.nodel-node-list-item').evaluateAll((elements) => elements.every((element) => getComputedStyle(element).textDecorationLine === 'none'))).toBe(true);
    const host = await page.evaluate(() => window.location.host);
    await expectCountBelowControls(page, 'local', `${Object.keys(nodes).length} nodes on ${host}`);
    await expect(list.locator('.nodel-node-list-host')).toHaveCount(0);
    await expect(list.locator('nodel-host-icon, .nodel-list-item-affordance, .nodel-list')).toHaveCount(0);
    await expect(rows.first()).toHaveAttribute('href', '/nodes/Brightsign/');
    const centerOffset = await rows.first().evaluate((element) => {
      const row = element.getBoundingClientRect();
      const name = element.querySelector('.nodel-node-list-name')!.getBoundingClientRect();
      return Math.abs((row.top + row.bottom - name.top - name.bottom) / 2);
    });
    expect(centerOffset).toBeLessThanOrEqual(1);
    await expectLocalNameOpticalCenter(rows.first());

    await page.setViewportSize({ width: 320, height: 760 });
    const wrapped = 'Wrapped Local Node Name '.repeat(8);
    await page.locator('nodel-node-list[scope="local"]').evaluate((element, value) => {
      const state = (element as HTMLElement & { state: { lst: Array<{ name: string }> } }).state;
      const row = state.lst[0];
      if (!row) throw new Error('Missing first local row.');
      const jq = (window as unknown as { $: { observable(target: object): { setProperty(name: string, value: string): void } } }).$;
      jq.observable(row).setProperty('name', value);
    }, wrapped);
    await expect(rows.first().locator('.nodel-node-list-name')).toHaveText(wrapped);
    await expectLocalNameOpticalCenter(rows.first());

    if (testInfo.project.name.includes('mobile')) {
      const overflow = await list.evaluate((element) => ({
        document: document.documentElement.scrollWidth > window.innerWidth,
        list: element.scrollWidth > element.clientWidth
      }));
      expect(overflow).toEqual({ document: false, list: false });
    }

    await expect(list).toHaveScreenshot('node-list-collection.png');
  });

  for (const scope of ['local', 'network'] as const) {
    test(`spaces ${scope} Load more only when pagination is available`, async ({ page }) => {
      const items = Array.from({ length: 21 }, (_, index) => ({
        address: `http://node${index}.test:8085/nodes/Node${index}/`,
        host: `node${index}.test:8085`,
        name: `Node ${String(index).padStart(2, '0')}`,
        node: `Node ${String(index).padStart(2, '0')}`
      }));
      if (scope === 'local') {
        await page.route('**/REST', (route) => route.fulfill({ json: { nodes: Object.fromEntries(items.map((item, index) => [
          String(index), { name: item.name, address: `/nodes/${item.node.replaceAll(' ', '')}/` }
        ])) } }));
      } else {
        await page.route('**/REST/nodeURLs', (route) => route.fulfill({ json: items }));
        await page.route(/http:\/\/node\d+\.test:8085\/REST/, (route) => route.fulfill({ json: {} }));
      }
      await page.goto(`/nodes.html#${scope === 'local' ? 'Locals' : 'Network'}`, { waitUntil: 'domcontentloaded' });
      const list = await waitForNodeList(page, scope, 20);
      const more = page.locator(`nodel-node-list[scope="${scope}"] .nodel-node-list-more`);
      const component = page.locator(`nodel-node-list[scope="${scope}"]`);
      const gap = async () => {
        const last = await list.locator(':scope > li').last().boundingBox();
        const button = await more.boundingBox();
        expect(last).not.toBeNull();
        expect(button).not.toBeNull();
        return button!.y - last!.y - last!.height;
      };
      await expect(more).toBeVisible();
      expect(await gap()).toBeCloseTo(16, 0);

      await component.locator('.nodel-node-list-show').selectOption('100');
      await expect(list.locator(':scope > li')).toHaveCount(21);
      await expect(more).toHaveCount(0);
      expect(await list.evaluate((element) => getComputedStyle(element.querySelector('.nodel-node-list-more') ?? element).marginBlockStart)).toBe('0px');
    });
  }

  test('renders a flat network directory with stacked labels and decorative host icons', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced colours uses focused assertions rather than screenshots.');
    const list = await openNetworkNodeList(page);
    await disableAnimations(page);
    await expect(list.locator('.nodel-node-list-item[data-reachability="unreachable"]')).toHaveCount(1);
    await expectCountBelowControls(page, 'network', '3 nodes');
    await expect(list.locator('.nodel-node-list-host')).toHaveCount(3);
    await expect(list.locator('.nodel-node-list-item').nth(1)).toHaveAttribute('href', 'http://beta.test:8085/nodes/Beta/');
    const readable = await list.locator('.nodel-node-list-item').first().locator('.nodel-node-list-name').evaluate((element) => getComputedStyle(element).color);
    const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(contrast(parseRgb(readable), parseRgb(canvas))).toBeGreaterThanOrEqual(4.5);
    await directoryNameUnderline(page, list.locator('.nodel-node-list-item').first().locator('.nodel-node-list-name'));
    await expect(list.locator('.nodel-node-list-item').first().locator('.nodel-node-list-host')).toHaveCSS('text-decoration-line', 'none');
    const unreachable = list.locator('.nodel-node-list-item').nth(1);
    await expect(unreachable).toHaveClass(/is-unreachable/);
    await directoryNameUnderline(page, unreachable.locator('.nodel-node-list-name'));
    await expect(unreachable.locator('.nodel-node-list-host')).toHaveCSS('text-decoration-line', 'none');
    const cue = unreachable.getByRole('img', { name: 'Unreachable' });
    await expect(cue).toBeVisible();
    await expect(cue).toHaveAttribute('title', 'Unreachable');
    await expect(cue).toHaveText('');
    await expect(cue.locator('svg[data-icon="link-slash"] path')).toHaveCount(1);
    await expect(unreachable).toHaveAccessibleName('Beta Display beta.test:8085 Unreachable');
    await expect(unreachable).toHaveAttribute('data-reachability', 'unreachable');
    const unreachableTextContrast = await unreachable.evaluate((element) => {
      const background = getComputedStyle(element).backgroundColor;
      const body = getComputedStyle(document.body).backgroundColor;
      return ['.nodel-node-list-name', '.nodel-node-list-host'].map((selector) => ({
        foreground: getComputedStyle(element.querySelector(selector)!).color,
        background,
        body,
      }));
    });
    for (const text of unreachableTextContrast) {
      const actualBackground = composite(parseRgb(text.background), parseRgb(text.body), alpha(text.background));
      expect(contrast(parseRgb(text.foreground), actualBackground)).toBeGreaterThanOrEqual(4.5);
    }
    await expect(list.locator('.nodel-node-list-item').nth(1)).toHaveCSS('opacity', '1');
    const failedRowVisuals = await unreachable.evaluate((element) => {
      const icon = element.querySelector('nodel-host-icon')!;
      const name = element.querySelector('.nodel-node-list-name')!;
      const host = element.querySelector('.nodel-node-list-host')!;
      const row = element.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      const nameBox = name.getBoundingClientRect();
      const hostBox = host.getBoundingClientRect();
      return {
        iconOpacity: getComputedStyle(icon).opacity,
        rowOpacity: getComputedStyle(element).opacity,
        leftGutter: iconBox.left - row.left,
        rightGutter: row.right - hostBox.right,
        labelAlignment: Math.abs(nameBox.left - hostBox.left),
      };
    });
    expect(failedRowVisuals.iconOpacity).toBe('0.35');
    expect(await unreachable.locator('nodel-host-icon').evaluate((icon) => getComputedStyle(icon).filter)).toBe('grayscale(1)');
    expect(failedRowVisuals.rowOpacity).toBe('1');
    expect(failedRowVisuals.leftGutter).toBeGreaterThanOrEqual(8);
    expect(failedRowVisuals.rightGutter).toBeGreaterThanOrEqual(8);
    expect(failedRowVisuals.labelAlignment).toBeLessThanOrEqual(1);
    await expectNetworkRowGeometry(list.locator('.nodel-node-list-item').first());
    await expectNetworkRowGeometry(unreachable);
    const fineHover = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
    expect(await list.locator('.nodel-node-list-name').evaluateAll((elements, desktopPointer) => elements.every((element) => getComputedStyle(element).textDecorationLine === (desktopPointer ? 'none' : 'underline')), fineHover)).toBe(true);
    expect(await list.locator('.nodel-node-list-host').evaluateAll((elements) => elements.every((element) => getComputedStyle(element).textDecorationLine === 'none'))).toBe(true);
    await expect(list.getByRole('link', { name: 'Alpha Display alpha.test:8085', exact: true })).toBeVisible();
    await expect(list.locator('nodel-host-icon[aria-hidden="true"] img[alt=""][src^="data:"]')).toHaveCount(3);
    await expect(list.locator('.nodel-list-item-affordance, .nodel-list')).toHaveCount(0);
    await expect(list).toHaveScreenshot('network-node-list-collection.png');
  });

  test('keeps the identicon left of stacked long network labels at 320px and 640px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const longName = 'Node'.repeat(80);
    const longHost = 'host'.repeat(80);
    const list = await openNetworkNodeList(page);
    await setNetworkRowText(page, 0, longName, longHost);
    const row = list.locator('.nodel-node-list-item').first();
    await expect(row.locator('.nodel-node-list-host')).toHaveText(longHost);
    await expect(row.locator('.nodel-node-list-name')).toHaveText(longName);
    await expectNetworkRowGeometry(row);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await row.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);

    await page.setViewportSize({ width: 640, height: 760 });
    await expectNetworkRowGeometry(row);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(list.locator('.nodel-node-list-item .nodel-node-list-name')).toHaveCount(networkNodes.length);
    await expect(list.locator('.nodel-node-list-item .nodel-node-list-host')).toHaveCount(networkNodes.length);
  });

  test('wraps an entity-like unbroken local host at 320px and aligns names with the filter', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const list = await openLocalNodeList(page);
    const host = `${'switch&amp;'.repeat(60)}management`;
    await setLocalHostText(page, host);
    await expect(page.locator('nodel-node-list[scope="local"] .nodel-node-list-local-host')).toHaveText(` on ${host}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    const filter = await page.locator('nodel-node-list[scope="local"] .nodel-node-list-filter').boundingBox();
    const name = await list.locator('.nodel-node-list-name').first().boundingBox();
    expect(filter).not.toBeNull();
    expect(name).not.toBeNull();
    expect(name!.x).toBeCloseTo(filter!.x, 1);
    await directoryNameUnderline(page, list.locator('.nodel-node-list-item').first().locator('.nodel-node-list-name'));
    await expect(list.locator('.nodel-node-list-host')).toHaveCount(0);
  });

  for (const scope of ['local', 'network'] as const) {
    test(`reflows the ${scope} directory at 320px with 200% text size`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 760 });
      const name = 'UnbrokenNodeName'.repeat(12);
      const host = `${'unbrokenhost'.repeat(5)}.test:8085`;
      const local = scope === 'local';
      if (local) {
        await page.route('**/REST', (route) => route.fulfill({ json: { nodes: { demo: { name, address: '/nodes/Demo/' } } } }));
      } else {
        await page.route('**/REST/nodeURLs', (route) => route.fulfill({ json: [{ name, host, address: `http://${host}/nodes/Demo/` }] }));
        await page.route(`http://${host}/REST`, (route) => route.fulfill({ json: {} }));
      }
      await page.goto(`/nodes.html#${local ? 'Locals' : 'Network'}`, { waitUntil: 'domcontentloaded' });
      await page.addStyleTag({ content: 'html { font-size: 200%; }' });
      const list = await waitForNodeList(page, scope, 1);
      const row = list.locator('.nodel-node-list-item');
      const label = row.locator('.nodel-node-list-name');
      const hostText = row.locator('.nodel-node-list-host');
      await expect(label).toHaveText(name);
      if (!local) await expect(hostText).toHaveText(host);

      if (local) await page.getByRole('button', { name: 'Add node here' }).click();

      expect(await page.evaluate(() => ({
        textSize: getComputedStyle(document.documentElement).fontSize,
        viewportWidth: window.innerWidth,
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }))).toEqual({ textSize: '32px', viewportWidth: 320, overflows: false });

      const controls = page.locator(`nodel-node-list[scope="${scope}"] .nodel-node-list-controls`);
      const boxes = [list, row, controls];
      if (local) {
        const form = page.locator('nodel-add-node form');
        boxes.push(form);
        for (const control of [form.getByLabel('Node name'), form.getByLabel('Template'),
          form.getByRole('button', { name: 'Cancel', exact: true }), form.getByRole('button', { name: 'Add', exact: true })]) {
          await expect(control).toBeVisible();
          const formBox = await form.boundingBox();
          const controlBox = await control.boundingBox();
          expect(formBox).not.toBeNull();
          expect(controlBox).not.toBeNull();
          expect(controlBox!.x).toBeGreaterThanOrEqual(formBox!.x - 0.5);
          expect(controlBox!.x + controlBox!.width).toBeLessThanOrEqual(formBox!.x + formBox!.width + 0.5);
        }
      }
      for (const box of boxes) {
        await expect(box).toBeVisible();
        expect(await box.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.scrollWidth <= element.clientWidth && rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
        })).toBe(true);
      }
      for (const text of local ? [label] : [label, hostText]) {
        const fragments = await text.evaluate((element) => {
          const rowBounds = element.closest('a')!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          return [...range.getClientRects()].map(({ left, right, top, bottom }) => ({
            top,
            contained: left >= rowBounds.left - 0.5 && right <= rowBounds.right + 0.5
              && top >= rowBounds.top - 0.5 && bottom <= rowBounds.bottom + 0.5,
          }));
        });
        expect(new Set(fragments.map(({ top }) => top)).size).toBeGreaterThan(1);
        expect(fragments.every(({ contained }) => contained)).toBe(true);
      }
    });
  }

  test('reflows busy and canceled Add Node feedback at 320px with 200% text', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.route('**/REST/**', (route) => route.fulfill({ json: [] }));
    await openLocalNodeList(page);
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    const component = page.locator('nodel-add-node');
    await component.getByRole('button', { name: 'Add node here' }).click();
    const form = component.locator('form');
    // Drive the bound busy view without ever submitting a create request.
    await component.evaluate((element) => {
      (element as HTMLElement & { setState(value: { submitting: boolean; status: string }): void })
        .setState({ submitting: true, status: 'Creating node...' });
    });
    for (const busy of [true, false]) {
      const feedback = form.getByRole(busy ? 'status' : 'alert');
      await expect(feedback).toHaveText(busy ? 'Creating node...' : 'Operation canceled.');
      const cancel = form.getByRole('button', { name: busy ? 'Cancel operation' : 'Cancel', exact: true });
      const add = form.getByRole('button', { name: 'Add', exact: true });
      await expect(add).toBeEnabled({ enabled: !busy });
      const bounds = (await form.boundingBox())!;
      const boxes = [];
      for (const item of [feedback, cancel, add]) {
        const box = (await item.boundingBox())!;
        expect.soft(box.width).toBeGreaterThan(0);
        expect.soft(box.x).toBeGreaterThanOrEqual(bounds.x - 0.5);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.5);
        expect.soft(await item.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(element);
          return [...text.getClientRects()].every((line) => line.left >= rect.left - 0.5 && line.right <= rect.right + 0.5);
        })).toBe(true);
        for (const other of boxes) {
          expect.soft(box.y >= other.y + other.height || other.y >= box.y + box.height
            || box.x >= other.x + other.width || other.x >= box.x + box.width).toBe(true);
        }
        boxes.push(box);
      }
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (busy) await cancel.click();
    }
  });

  test('navigates from the full local row target', async ({ page }) => {
    await page.route('**/REST', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ nodes }) }));
    await page.route('**/nodes/Brightsign/', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Brightsign node</title>' }));
    await page.goto('/nodes.html#Locals', { waitUntil: 'domcontentloaded' });
    const list = await waitForNodeList(page, 'local', Object.keys(nodes).length);
    const row = list.locator('.nodel-node-list-item').first();
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    await row.click({ position: { x: box!.width - 2, y: box!.height / 2 } });
    await expect(page).toHaveURL(/\/nodes\/Brightsign\/$/);
    await expect(page).toHaveTitle('Brightsign node');
  });

  test('retains the hovered and keyboard-focused anchor across polling and individual host probes', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Uninterrupted mouse hover and keyboard focus are checked on desktop.');
    await page.route('**/nodes.html*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('scope="network"', 'scope="network" poll-interval="1500"') });
    });
    let finishPoll!: () => void;
    let finishBeta!: () => void;
    let finishAlpha!: () => void;
    let finishReorder!: () => void;
    let polls = 0;
    let betaProbes = 0;
    let alphaProbes = 0;
    await page.route('**/REST/nodeURLs', async (route) => {
      if (++polls === 2) await new Promise<void>((resolve) => { finishPoll = resolve; });
      if (polls === 3) await new Promise<void>((resolve) => { finishReorder = resolve; });
      await route.fulfill({ json: polls < 3 ? networkNodes : networkNodes.map((node) => (
        node === networkNodes[0] ? { ...node, node: 'Zeta' } : node
      )) });
    });
    await page.route('http://alpha.test:8085/REST', async (route) => {
      if (++alphaProbes === 1) {
        await route.abort('failed');
      } else {
        if (alphaProbes === 2) await new Promise<void>((resolve) => { finishAlpha = resolve; });
        await route.fulfill({ json: {} });
      }
    });
    await page.route('http://beta.test:8085/REST', async (route) => {
      if (++betaProbes === 1) await new Promise<void>((resolve) => { finishBeta = resolve; });
      await route.fulfill({ json: {} });
    });
    await page.route('http://gamma.test:8085/REST', (route) => route.fulfill({ json: {} }));
    await page.goto('/nodes.html?filter=Display#Network', { waitUntil: 'domcontentloaded' });
    const list = await waitForNodeList(page, 'network', 3);
    const alphaRow = list.locator('a[href*="alpha.test"]');
    const betaRow = list.locator('a[href*="beta.test"]');
    await expect(alphaRow).toHaveAttribute('data-reachability', 'unreachable');
    await expect(list.locator('a[href*="gamma.test"]')).toHaveAttribute('data-reachability', 'reachable');
    await expect.poll(() => Boolean(finishBeta)).toBe(true);
    await expect(betaRow).toHaveAttribute('data-reachability', 'unknown');
    await expect(betaRow.locator('.nodel-node-list-reachability')).toHaveCount(0);

    await tabTo(page, alphaRow);
    const bounds = (await alphaRow.boundingBox())!;
    await alphaRow.hover({ position: { x: bounds.width - 2, y: bounds.height / 2 } });
    const original = (await alphaRow.elementHandle())!;
    const originalHighlight = (await alphaRow.locator('strong').elementHandle())!;
    const hover = await original.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(alpha(hover)).toBeGreaterThan(0);
    const expectUninterrupted = async () => {
      expect(await original.evaluate((element) => ({
        connected: element.isConnected,
        focused: element === document.activeElement,
        hovered: element.matches(':hover'),
        background: getComputedStyle(element).backgroundColor
      }))).toEqual({ connected: true, focused: true, hovered: true, background: hover });
      expect(await originalHighlight.evaluate((element) => element.isConnected && element.textContent === 'Display')).toBe(true);
    };

    finishBeta();
    await expect(betaRow).toHaveAttribute('data-reachability', 'reachable');
    await expectUninterrupted();
    await expect.poll(() => Boolean(finishPoll)).toBe(true);
    await expectUninterrupted();
    finishPoll();
    await expect.poll(() => Boolean(finishAlpha)).toBe(true);
    await expect(alphaRow).toHaveAttribute('data-reachability', 'unreachable');
    await expectUninterrupted();
    finishAlpha();
    await expect(alphaRow).toHaveAttribute('data-reachability', 'reachable');
    await expectUninterrupted();

    // Reordering may move the target away from the pointer, but must not detach or blur it.
    await original.evaluate((element) => element.addEventListener('blur', () => { element.dataset.blurred = 'true'; }));
    await expect.poll(() => Boolean(finishReorder)).toBe(true);
    finishReorder();
    await expect(list.locator('li:last-of-type > a')).toHaveAttribute('href', /alpha\.test/);
    expect(await original.evaluate((element) => element === document.activeElement && !element.dataset.blurred)).toBe(true);
    await page.keyboard.press('Tab');
    await expect(alphaRow).not.toBeFocused();
  });

  test('keeps malformed local rows non-navigable and visibly unavailable', async ({ page }) => {
    await page.route('**/REST', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ nodes: {
      malformed: { name: 'Node\ud800' },
      valid: { name: 'Valid Node' }
    } }) }));
    await page.goto('/nodes.html#Locals', { waitUntil: 'domcontentloaded' });
    const list = await waitForNodeList(page, 'local', 2);
    const row = list.locator('.nodel-node-list-item.is-disabled');
    const name = row.locator('.nodel-node-list-name');
    expect(await row.getAttribute('href')).toBeNull();
    await expect(row).toHaveAttribute('aria-disabled', 'true');
    await expect(row).toHaveAttribute('tabindex', '0');
    await expect(row).not.toHaveClass(/is-unreachable/);
    await expect(row).toHaveCSS('text-decoration-line', 'none');
    await expect(name).toHaveCSS('text-decoration-line', 'none');
    const enabledRow = list.getByRole('link', { name: 'Valid Node' });
    const enabled = enabledRow.locator('.nodel-node-list-name');
    await directoryNameUnderline(page, enabled);
    if (!await page.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
      const muted = page.locator('nodel-node-list[scope="local"] .nodel-node-list-total');
      const color = (label: Locator) => label.evaluate((element) => getComputedStyle(element).color);
      expect(await color(name)).toBe(await color(muted));
      expect(await color(name)).not.toBe(await color(enabled));
    }

    const box = (await row.boundingBox())!;
    const nameBox = (await name.boundingBox())!;
    const resting = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(alpha(resting)).toBe(0);
    for (const x of [nameBox.x + 4, box.x + box.width - 2]) {
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      const hit = await row.evaluate((element, point) => {
        const target = document.elementFromPoint(point.x, point.y);
        return { rowHit: target?.closest('.nodel-node-list-item') === element,
          cursor: target && getComputedStyle(target).cursor };
      }, { x, y });
      expect(hit).toEqual({ rowHit: true, cursor: 'not-allowed' });
      await expect(row).toHaveCSS('background-color', resting);
      await page.mouse.down();
      await expect(row).toHaveCSS('background-color', resting);
      await page.mouse.up();
    }
    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/nodes\.html#Locals$/);
  });

  test('distinguishes unreachable safe links with a graphical shape in forced colours', async ({ page }, testInfo) => {
    test.skip(!isForcedColoursProject(testInfo), 'Forced-colours status distinctions run in the dedicated project.');
    const list = await openNetworkNodeList(page);
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    const reachable = list.locator('.nodel-node-list-item[data-reachability="reachable"]');
    const unreachable = list.locator('.nodel-node-list-item[data-reachability="unreachable"]');
    await expect(reachable).toHaveCount(2);
    await expect(unreachable).toHaveCount(1);
    await expect(reachable.locator('.nodel-node-list-reachability')).toHaveCount(0);
    const cue = unreachable.getByRole('img', { name: 'Unreachable' });
    await expect(cue).toHaveText('');
    await expect(cue.locator('svg[data-icon="link-slash"]')).toBeVisible();
    await expect(unreachable).toHaveAttribute('href', 'http://beta.test:8085/nodes/Beta/');
    await expect(unreachable).not.toHaveAttribute('aria-disabled', 'true');
    await directoryNameUnderline(page, unreachable.locator('.nodel-node-list-name'));

    const colours = await cue.locator('path').evaluate((path) => {
      const background = getComputedStyle(document.documentElement).backgroundColor;
      return { background, cue: getComputedStyle(path).fill };
    });
    expect(contrast(parseRgb(colours.cue), parseRgb(colours.background))).toBeGreaterThanOrEqual(3);
  });

  test('renders grouped links in the node drawer across responsive themes', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced colours uses focused assertions rather than screenshots.');
    const drawer = await openNodeDrawer(page);
    const customUiList = drawer.locator('[data-node-menu-custom-ui-list]');
    const referenceList = drawer.locator('[data-node-menu-reference-list]');
    await expect(customUiList).toBeVisible();
    await expect(referenceList).toBeVisible();
    await expect(drawer.locator('.nodel-node-menu-link-list .nodel-list-item-affordance[data-icon="chevron-right"]')).toHaveCount(5);
    await expect(drawer).toHaveScreenshot('node-drawer-grouped-list.png');
  });

  test('keeps directory rows accessible with visible link contrast and actual anchor focus', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Axe and standard focus checks run in desktop colour themes.');
    const list = await openLocalNodeList(page);
    const row = list.locator('.nodel-node-list-item').first();
    await expect(row.locator('.nodel-node-list-name')).toHaveCSS('text-decoration-line', 'none');
    const results = await new AxeBuilder({ page })
      .include('nodel-node-list')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(results.violations).toEqual([]);

    const foreground = await row.locator('.nodel-node-list-name').evaluate((element) => {
      return getComputedStyle(element).color;
    });
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(contrast(parseRgb(foreground), parseRgb(background))).toBeGreaterThanOrEqual(4.5);

    await tabTo(page, row);
    await expect(row).toBeFocused();
    await expect(row.locator('.nodel-node-list-name')).toHaveCSS('text-decoration-line', 'underline');
    await expectContainedFocus(row, list);
  });

  test('keeps the row-count options readable in colour themes', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Native option colour checks run in desktop colour themes.');
    await openLocalNodeList(page);
    const colours = await page.locator('.nodel-node-list-show option').first().evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, foreground: style.color };
    });

    expect(contrast(parseRgb(colours.foreground), parseRgb(colours.background))).toBeGreaterThanOrEqual(4.5);
  });

  test('uses quiet hover and pressed feedback without a row shell', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Pointer-state checks run in desktop colour themes.');
    const list = await openLocalNodeList(page);
    const row = list.locator('.nodel-node-list-item').first();
    const readStyle = () => row.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
      };
    });
    const rest = await readStyle();
    await row.hover();
    await expect(row.locator('.nodel-node-list-name')).toHaveCSS('text-decoration-line', 'underline');
    await expect.poll(async () => {
      const style = await readStyle();
      return `${style.backgroundColor}|${style.backgroundImage}`;
    }).not.toBe(`${rest.backgroundColor}|${rest.backgroundImage}`);
    const hovered = await readStyle();
    expect(hovered.borderWidth).toBe('0px');
    expect(hovered.boxShadow).toBe('none');

    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    await row.evaluate((element) => element.addEventListener('click', (event) => event.preventDefault(), { once: true }));
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await expect.poll(async () => {
      const style = await readStyle();
      return `${style.backgroundColor}|${style.backgroundImage}`;
    }).not.toBe(`${rest.backgroundColor}|${rest.backgroundImage}`);
    const active = await readStyle();
    expect(active.backgroundColor).not.toBe(rest.backgroundColor);
    expect(active.backgroundImage).toBe('none');
    expect(active.borderWidth).toBe('0px');
    expect(active.boxShadow).toBe('none');
    await page.mouse.up();
  });

  test('keeps directory focus visible in increased contrast', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Increased-contrast checks run in desktop colour themes.');
    await setMediaFeature(page, 'prefers-contrast', 'more');
    const supported = await page.evaluate(() => matchMedia('(prefers-contrast: more)').matches);
    test.skip(!supported, 'This Chromium build cannot emulate prefers-contrast.');
    const list = await openLocalNodeList(page);
    const row = list.locator('.nodel-node-list-item').first();
    await tabTo(page, row);
    await expect(row.locator('.nodel-node-list-name')).toHaveCSS('text-decoration-line', 'underline');
    await expect(row).toHaveCSS('outline-width', '3px');
    const offset = await row.evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineOffset));
    expect(offset).toBeGreaterThanOrEqual(0);
    await expectContainedFocus(row, list);
  });

  test('uses inset rounded row feedback without changing divider geometry', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Row target geometry checks run in desktop colour themes.');
    const list = await openNetworkNodeList(page);
    const row = list.locator('.nodel-node-list-item').first();
    const bounds = await row.evaluate((element) => {
      const rowRect = element.getBoundingClientRect();
      const iconRect = element.querySelector('nodel-host-icon')!.getBoundingClientRect();
      const hostRect = element.querySelector('.nodel-node-list-host')!.getBoundingClientRect();
      return { radius: getComputedStyle(element).borderRadius, left: iconRect.left - rowRect.left, right: rowRect.right - hostRect.right };
    });
    expect(bounds.radius).toBe('5px');
    expect(bounds.left).toBeGreaterThanOrEqual(8);
    expect(bounds.right).toBeGreaterThanOrEqual(8);
    await row.hover();
    await expect(row).toHaveCSS('border-radius', '5px');
    await tabTo(page, row);
    await expect(row).toHaveCSS('border-radius', '5px');
    await expectContainedFocus(row, list);
    const adjacent = list.locator(':scope > li + li').first();
    await expect(adjacent).toHaveCSS('border-top-width', '1px');
    await expect(adjacent).toHaveCSS('border-radius', '0px');
  });

  test('keeps the directory collection transparent and borderless', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Collection surface checks run in desktop colour themes.');
    const list = await openLocalNodeList(page);
    await expect(list).toHaveCSS('background-image', 'none');
    await expect(list).toHaveCSS('border-width', '0px');
    await expect(list).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });

  test('keeps directory focus visible in forced colours', async ({ page }, testInfo) => {
    test.skip(!isForcedColoursProject(testInfo), 'Forced-colours checks run in the dedicated project.');
    const list = await openLocalNodeList(page);
    const row = list.locator('.nodel-node-list-item').first();
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    await tabTo(page, row);
    await expect(row.locator('.nodel-node-list-name')).toHaveCSS('text-decoration-line', 'underline');
    await expect(row).toHaveCSS('outline-width', '3px');
    const offset = await row.evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineOffset));
    expect(offset).toBeGreaterThanOrEqual(0);
    await expectContainedFocus(row, list);
  });
});

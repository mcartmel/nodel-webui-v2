import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const nodeDescription = `${'A rendered node description long enough to expose its real expansion control. '.repeat(18)}\n\n${'Further description content verifies that the control is backed by the description component, not a test-only button. '.repeat(10)}`;

async function openCatalogue(page: Page, pageId: string) {
  const id = pageId.replace(/[^a-z\d]/gi, '');
  await page.goto(`/components.html#${id}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator(`nodel-page[data-page-id="${id}"][active]`)).toBeVisible();
}

async function focusByTab(page: Page, start: Locator, target: Locator) {
  await expect(start).toBeVisible();
  await start.focus();
  await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  expect(await target.evaluate((element) => element.matches(':focus-visible')), 'target must be keyboard-focused through Tab').toBe(true);
}

async function insertStartBefore(page: Page, target: Locator, fixtureId: string) {
  await target.evaluate((element, id) => {
    const start = document.createElement('button');
    start.type = 'button';
    start.dataset.focusStart = id;
    start.textContent = 'Keyboard focus start';
    start.style.cssText = 'position:fixed;left:8px;top:8px;z-index:10000';
    element.parentElement?.insertBefore(start, element);
  }, fixtureId);
  return page.locator(`[data-focus-start="${fixtureId}"]`);
}

async function focusRing(target: Locator) {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    const token = document.createElement('span');
    token.style.color = `rgb(${style.getPropertyValue('--nodel-focus')})`;
    document.body.append(token);
    const expectedColor = getComputedStyle(token).color;
    token.remove();
    const shadowColors = [...style.boxShadow.matchAll(/rgb\([^)]*\)/g)].map((match) => match[0]);
    const shadowColor = shadowColors.find((color) => color === expectedColor) ?? shadowColors.at(-1) ?? null;
    return { boxShadow: style.boxShadow, shadowColor, expectedColor };
  });
}

async function expectFocusRingDuringSpace(page: Page, start: Locator, target: Locator) {
  await expect(target).toBeEnabled();
  await focusByTab(page, start, target);
  const focused = await focusRing(target);
  expect(focused.shadowColor, 'Tab focus ring must use the resolved focus colour').toBe(focused.expectedColor);

  await page.keyboard.down('Space');
  try {
    expect(await target.evaluate((element) => element.matches(':focus-visible:active')), 'the real Space press must leave the control both focus-visible and active').toBe(true);
    expect(await focusRing(target), 'the focus ring must survive while Space is held').toMatchObject({ boxShadow: focused.boxShadow, shadowColor: focused.expectedColor });
  } finally {
    await page.keyboard.up('Space');
  }
}

async function focusOutline(target: Locator) {
  return target.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.outline = '3px solid Highlight';
    document.body.append(probe);
    const expectedColor = getComputedStyle(probe).outlineColor;
    probe.remove();
    const style = getComputedStyle(element);
    return { color: style.outlineColor, expectedColor, width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle };
  });
}

async function expectContrastMode(page: Page, increased: boolean, forced: boolean) {
  expect(await page.evaluate(() => ({
    increased: matchMedia('(prefers-contrast: more)').matches,
    forced: matchMedia('(forced-colors: active)').matches
  }))).toEqual({ increased, forced });
}

async function selectedPalettePreset(page: Page) {
  await openCatalogue(page, 'Palette');
  await page.evaluate(() => {
    const fixture = document.createElement('div');
    fixture.dataset.paletteWidgetFixture = '';
    fixture.innerHTML = '<nodel-palette value="#0000ff"><nodel-button value="#0000ff">Blue preset</nodel-button></nodel-palette>';
    document.body.append(fixture);
  });
  const preset = page.locator('[data-palette-widget-fixture] nodel-palette nodel-button[active] .nodel-button-touch');
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  return preset;
}

async function installDemoNode(page: Page, gateAction = false) {
  let releaseAction = () => {};
  const actionGate = gateAction ? new Promise<void>((resolve) => { releaseAction = resolve; }) : Promise.resolve();
  await page.route('**/nodes/Demo/REST/activity?from=*', (route) => route.fulfill({ json: [
    { seq: 1, timestamp: '2026-12-01T10:00:00Z', source: 'local', type: 'action', alias: 'Start', arg: {} }
  ] }));
  await page.route('**/nodes/Demo/REST/console?*', (route) => route.fulfill({ json: [] }));
  await page.route('**/nodes/Demo/REST/', (route) => route.fulfill({ json: { name: 'Demo', desc: nodeDescription } }));
  await page.route('**/nodes/Demo/REST/actions', (route) => route.fulfill({ json: {
    Start: { name: 'Start', title: 'Start operation', desc: 'Start the demo operation.', group: 'Operations', schema: { type: 'object', properties: { enabled: { type: 'boolean', title: 'Enabled' } } } }
  } }));
  await page.route('**/nodes/Demo/REST/events', (route) => route.fulfill({ json: {} }));
  await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: { type: 'object', properties: {} } }));
  await page.route('**/nodes/Demo/REST/params', (route) => route.fulfill({ json: {} }));
  await page.route('**/nodes/Demo/REST/remote/schema', (route) => route.fulfill({ json: { type: 'object', properties: {} } }));
  await page.route('**/nodes/Demo/REST/remote', (route) => route.fulfill({ json: { actions: {}, events: {} } }));
  await page.route('**/nodes/Demo/REST/files', (route) => route.fulfill({ json: [{ path: 'script.py', size: 1 }] }));
  await page.route('**/nodes/Demo/REST/files/contents?path=*', (route) => route.fulfill({ contentType: 'text/plain', body: 'pass' }));
  await page.route('**/nodes/Demo/REST/hasRestarted*', (route) => route.fulfill({ json: { timestamp: null } }));
  await page.route('**/REST/nodeURLsForNode', (route) => route.fulfill({ json: [{ node: 'Demo', address: 'http://127.0.0.1:4173/nodes/Demo/', host: '127.0.0.1' }] }));
  await page.route('**/nodes/Demo/nodel.html', async (route) => {
    const response = await page.request.get(new URL('/nodel.html', route.request().url()).toString());
    await route.fulfill({ response });
  });
  await page.route('**/nodes/Demo/v2/**', async (route) => {
    const url = new URL(route.request().url());
    url.pathname = url.pathname.replace(/^\/nodes\/Demo/, '');
    await route.fulfill({ response: await page.request.get(url.toString()) });
  });
  if (gateAction) {
    await page.route('**/nodes/Demo/REST/actions/Start/call', async (route) => {
      await actionGate;
      await route.fulfill({ json: {} });
    });
  } else {
    await page.route('**/nodes/Demo/REST/actions/Start/call', (route) => route.fulfill({ json: {} }));
  }
  return releaseAction;
}

async function installKeyboardNode(page: Page, failures: { bindings?: boolean; save?: boolean; delete?: boolean } = {}) {
  let releaseAction = () => {};
  let releaseArm = () => {};
  let releaseParams = () => {};
  let releaseBindings = () => {};
  let releaseFileSave = () => {};
  let releaseDelete = () => {};
  const actionGate = new Promise<void>((resolve) => { releaseAction = resolve; });
  const armGate = new Promise<void>((resolve) => { releaseArm = resolve; });
  const paramsGate = new Promise<void>((resolve) => { releaseParams = resolve; });
  const bindingsGate = new Promise<void>((resolve) => { releaseBindings = resolve; });
  const fileSaveGate = new Promise<void>((resolve) => { releaseFileSave = resolve; });
  const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
  const counts = { action: 0, pulse: 0, emit: 0, params: 0, bindings: 0, save: 0, delete: 0, arm: 0, volumeUp: 0, volumeStop: 0 };
  let notesContent = 'note';
  await installDemoNode(page);
  await page.route('**/nodes/Demo/REST/actions', (route) => route.fulfill({ json: {
    Start: { name: 'Start', title: 'Start operation', schema: { type: 'object', properties: { value: { type: 'string', title: 'Value', required: true } } } },
    Pulse: { name: 'Pulse', title: 'Pulse action' },
    Arm: { name: 'Arm', title: 'Arm action' },
    VolumeUp: { name: 'VolumeUp', title: 'Volume up action' },
    VolumeStop: { name: 'VolumeStop', title: 'Volume stop action' }
  } }));
  await page.route('**/nodes/Demo/REST/events', (route) => route.fulfill({ json: {
    Notify: { name: 'Notify', title: 'Notify event', schema: { type: 'object', properties: { value: { type: 'string', title: 'Value' } } } }
  } }));
  await page.route('**/nodes/Demo/REST/actions/Start/call', async (route) => {
    counts.action += 1;
    await actionGate;
    await route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/actions/Pulse/call', (route) => {
    counts.pulse += 1;
    return route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/actions/Arm/call', async (route) => {
    counts.arm += 1;
    await armGate;
    await route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/actions/VolumeUp/call', (route) => {
    counts.volumeUp += 1;
    return route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/actions/VolumeStop/call', (route) => {
    counts.volumeStop += 1;
    return route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/events/Notify/emit', async (route) => {
    counts.emit += 1;
    await route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: { type: 'object', properties: { room: { type: 'string', title: 'Room' } } } }));
  await page.route('**/nodes/Demo/REST/params', (route) => route.fulfill({ json: { room: 'Kitchen' } }));
  await page.route('**/nodes/Demo/REST/params/save', async (route) => {
    counts.params += 1;
    await paramsGate;
    await route.fulfill({ json: {} });
  });
  await page.route('**/nodes/Demo/REST/remote/schema', (route) => route.fulfill({ json: { type: 'object', properties: {
    actions: { type: 'object', properties: { Start: { type: 'object', title: 'Start binding', properties: { node: { type: 'string' }, action: { type: 'string', enum: ['Start'] } } } } },
    events: { type: 'object', properties: {} }
  } } }));
  await page.route('**/nodes/Demo/REST/remote', (route) => route.fulfill({ json: { actions: { Start: { node: 'Demo', action: 'Start' } }, events: {} } }));
  await page.route('**/nodes/Demo/REST/remote/save', async (route) => {
    counts.bindings += 1;
    await bindingsGate;
    await route.fulfill(failures.bindings ? { status: 500, body: 'Bindings save failed' } : { json: {} });
  });
  await page.route('**/nodes/Demo/REST/files', (route) => route.fulfill({ json: [{ path: 'notes.txt', size: 4 }, { path: 'script.py', size: 4 }] }));
  await page.route('**/nodes/Demo/REST/files/contents?path=*', (route) => {
    const path = new URL(route.request().url()).searchParams.get('path');
    return route.fulfill({ contentType: 'text/plain', body: path === 'notes.txt' ? notesContent : 'pass' });
  });
  await page.route('**/nodes/Demo/REST/files/save?path=*', async (route) => {
    counts.save += 1;
    await fileSaveGate;
    if (!failures.save) notesContent = route.request().postData() ?? notesContent;
    await route.fulfill(failures.save ? { status: 500, body: 'File save failed' } : { json: {} });
  });
  await page.route('**/nodes/Demo/REST/files/delete?path=*', async (route) => {
    counts.delete += 1;
    await deleteGate;
    await route.fulfill(failures.delete ? { status: 500, body: 'File delete failed' } : { json: {} });
  });
  return { counts, releaseAction, releaseArm, releaseParams, releaseBindings, releaseFileSave, releaseDelete };
}

async function openGroupedListRow(page: Page) {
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
  await page.route('**/REST/', (route) => route.fulfill({ json: { name: 'Grouped List Review' } }));
  await page.route('**/REST/files', (route) => route.fulfill({ json: [
    { path: 'content/control.html' }, { path: 'content/overview.xml' }, { path: 'script.py' }
  ] }));
  await page.goto('/nodel.html', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-node-menu-open]').click();
  const row = page.locator('[data-node-menu-reference-list] > li > a.nodel-list-item').first();
  await expect(row).toBeVisible();
  return row;
}

function isDesktopTheme(testInfo: TestInfo) {
  return testInfo.project.name === 'chromium-light-desktop' || testInfo.project.name === 'chromium-dark-desktop';
}

test.describe('Unit A focus and contrast regressions', () => {
  for (const contrast of ['no-preference', 'more'] as const) {
    test(`Tab-focused selected palette and segmented options and pad retain the focus ring during Space press (contrast: ${contrast}, non-forced)`, async ({ page }, testInfo) => {
      test.skip(!isDesktopTheme(testInfo), 'Authored focus-colour comparisons run in light and dark Chromium.');
      await page.emulateMedia({ contrast, forcedColors: 'none' });

      await test.step('Selected palette preset', async () => {
        const preset = await selectedPalettePreset(page);
        await expectContrastMode(page, contrast === 'more', false);
        await expectFocusRingDuringSpace(page, await insertStartBefore(page, preset, 'palette'), preset);
      });

      await test.step('Selected segmented option', async () => {
        await openCatalogue(page, 'Segmented Choices');
        const segment = page.locator('[data-catalogue-example="toggles-segmented-choices"] nodel-segmented nodel-button[active] .nodel-button-touch').first();
        await expect(segment).toHaveAttribute('aria-checked', 'true');
        await expectContrastMode(page, contrast === 'more', false);
        await expectFocusRingDuringSpace(page, await insertStartBefore(page, segment, 'segmented'), segment);
      });

      await test.step('Directional pad button', async () => {
        await openCatalogue(page, 'DirectionalPads');
        const pad = page.locator('[data-catalogue-example="directional-pads"] .nodel-pad-button').first();
        await expectContrastMode(page, contrast === 'more', false);
        await expectFocusRingDuringSpace(page, await insertStartBefore(page, pad, 'pad'), pad);
      });
    });
  }

  test('Tab-focused stepper button keeps its focus ring while Space is held', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Authored focus-colour comparisons run in light and dark Chromium.');
    await openCatalogue(page, 'Steppers');
    const stepper = page.locator('[data-catalogue-example="stepper-options"] nodel-stepper');
    await expectFocusRingDuringSpace(page, stepper.locator('.nodel-stepper-shell'), stepper.locator('button.nodel-stepper-decrease'));
  });

  test('Tab-focused palette custom button keeps its focus ring while Space is held', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Authored focus-colour comparisons run in light and dark Chromium.');
    await openCatalogue(page, 'Palette');
    const palette = page.locator('[data-catalogue-example="palette-native"] nodel-palette');
    await expectFocusRingDuringSpace(page, palette.locator('.nodel-palette-value-input'), palette.locator('button.nodel-palette-custom-button'));
  });

  test('forced-colors plus increased contrast resolves interactive focus to system Highlight', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-forced-colors', 'System Highlight checks run in the forced-colours Chromium project.');
    await page.emulateMedia({ contrast: 'more', forcedColors: 'active' });
    await test.step('Selected palette preset', async () => {
      const preset = await selectedPalettePreset(page);
      await expectContrastMode(page, true, true);
      await focusByTab(page, await insertStartBefore(page, preset, 'forced-palette'), preset);
      const { expectedColor } = await focusOutline(preset);
      // Wait for the authored 200ms outline-colour transition to settle.
      await expect(preset).toHaveCSS('outline-color', expectedColor);
      await expect(preset).toHaveCSS('outline-style', 'solid');
      await expect(preset).toHaveCSS('outline-width', '3px');
    });

    await openCatalogue(page, 'Segmented Choices');
    const segmented = page.locator('[data-catalogue-example="toggles-segmented-choices"] nodel-segmented nodel-button[active] .nodel-button-touch').first();
    const start = await insertStartBefore(page, segmented, 'forced-segmented');
    await page.evaluate(() => document.documentElement.style.setProperty('--nodel-focus', '255 255 255'));
    await focusByTab(page, start, segmented);
    let outline = await focusOutline(segmented);
    // Wait for the authored 200ms outline-colour transition to settle.
    await expect(segmented).toHaveCSS('outline-color', outline.expectedColor);
    await expect(segmented).toHaveCSS('outline-style', 'solid');
    await expect(segmented).toHaveCSS('outline-width', '3px');

    await openCatalogue(page, 'DirectionalPads');
    const pad = page.locator('[data-catalogue-example="directional-pads"] .nodel-pad-button').first();
    const padStart = await insertStartBefore(page, pad, 'forced-pad');
    await focusByTab(page, padStart, pad);
    outline = await focusOutline(pad);
    await expect(pad).toHaveCSS('outline-color', outline.expectedColor);
    await expect(pad).toHaveCSS('outline-width', '3px');

    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const descriptionToggle = page.locator('nodel-description .nodel-description-toggle');
    await expect(descriptionToggle).toBeVisible();
    const app = page.locator('nodel-app');
    const toastHost = app.locator('nodel-toast-host');
    await toastHost.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ id: 'focus-test', message: 'Rendered toast', persistent: true }));
    const toastClose = toastHost.locator('.nodel-toast-close');
    await expect(toastClose).toBeVisible();
    for (const [name, target] of [['description-toggle', descriptionToggle], ['toast-close', toastClose]] as const) {
      const targetStart = await insertStartBefore(page, target, `forced-${name}`);
      await focusByTab(page, targetStart, target);
      outline = await focusOutline(target);
      await expect(target, `${name} focus must resolve to Highlight`).toHaveCSS('outline-color', outline.expectedColor);
      await expect(target).toHaveCSS('outline-width', '3px');
    }

    await openCatalogue(page, 'Faders');
    const nudge = page.locator('[data-catalogue-example="faders-vertical"] .nodel-fader-nudge-up').first();
    await expect(nudge).toBeVisible();
    const nudgeStart = await insertStartBefore(page, nudge, 'forced-nudge');
    await focusByTab(page, nudgeStart, nudge);
    outline = await focusOutline(nudge);
    await expect(nudge).toHaveCSS('outline-color', outline.expectedColor);
    await expect(nudge).toHaveCSS('outline-width', '3px');

    const row = await openGroupedListRow(page);
    const rowStart = await insertStartBefore(page, row, 'forced-list-row');
    await focusByTab(page, rowStart, row);
    outline = await focusOutline(row);
    await expect(row).toHaveCSS('outline-color', outline.expectedColor);
    await expect(row).toHaveCSS('outline-offset', '-3px');
  });

  test('grouped list row keeps its inset ring during hover and active pointer state', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Grouped-list inset shadow check runs in light and dark desktop Chromium.');
    const row = await openGroupedListRow(page);
    const start = await insertStartBefore(page, row, 'list-hover');
    await focusByTab(page, start, row);
    const focusedShadow = await focusRing(row);
    expect(focusedShadow.boxShadow).toContain('inset');
    expect(focusedShadow.shadowColor).toBe(focusedShadow.expectedColor);
    const bounds = await row.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await expect.poll(() => row.evaluate((element) => element.matches(':hover'))).toBe(true);
    const hoveredShadow = await focusRing(row);
    expect(hoveredShadow.boxShadow).toContain('inset');
    expect(hoveredShadow.shadowColor).toBe(focusedShadow.expectedColor);
    await page.mouse.down();
    expect(await row.evaluate((element) => element.matches(':active'))).toBe(true);
    const activeShadow = await focusRing(row);
    expect(activeShadow.boxShadow).toContain('inset');
    expect(activeShadow.shadowColor).toBe(focusedShadow.expectedColor);
    await page.mouse.up();
  });
});

test.describe('Unit A rendered runtime and motion regressions', () => {
  test('checks the real Actions & Signals Copy icon on its card for 4.5:1 and real toast/description controls', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Rendered copy contrast runs in light and dark desktop Chromium.');
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const section = page.locator('nodel-actsig details.nodel-actsig-section').first();
    await section.locator('summary').click();
    const copy = section.locator('.nodel-actsig-form .nodel-actsig-copy').first();
    await expect(copy).toBeVisible();
    const contrast = await copy.locator('svg').evaluate((svg) => {
      const parse = (value: string) => {
        const values = value.match(/[\d.]+/g)?.map(Number) ?? [];
        return { r: values[0] ?? 0, g: values[1] ?? 0, b: values[2] ?? 0, a: values[3] ?? 1 };
      };
      const blend = (front: ReturnType<typeof parse>, back: ReturnType<typeof parse>, opacity: number) => ({
        r: front.r * front.a * opacity + back.r * (1 - front.a * opacity),
        g: front.g * front.a * opacity + back.g * (1 - front.a * opacity),
        b: front.b * front.a * opacity + back.b * (1 - front.a * opacity), a: 1
      });
      const luminance = ({ r, g, b }: ReturnType<typeof parse>) => {
        const linear = (channel: number) => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      };
      const card = svg.closest('.nodel-card')!;
      const cardBackground = parse(getComputedStyle(card).backgroundColor);
      let alpha = Number.parseFloat(getComputedStyle(svg).opacity);
      let ancestor = svg.parentElement;
      while (ancestor && ancestor !== card) {
        alpha *= Number.parseFloat(getComputedStyle(ancestor).opacity);
        ancestor = ancestor.parentElement;
      }
      const path = svg.querySelector('path');
      const paint = parse(getComputedStyle(path ?? svg).fill === 'currentColor' ? getComputedStyle(svg).color : getComputedStyle(path ?? svg).fill);
      const rendered = blend(paint, cardBackground, alpha);
      const values = [luminance(rendered), luminance(cardBackground)].sort((a, b) => b - a);
      return { ratio: (values[0]! + 0.05) / (values[1]! + 0.05), iconOpacity: alpha, cardBackground: getComputedStyle(card).backgroundColor, iconColor: getComputedStyle(svg).color };
    });
    expect(contrast.iconOpacity).toBe(1);
    expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);

    const descriptionToggle = page.locator('nodel-description .nodel-description-toggle');
    await expect(descriptionToggle).toBeVisible();
    const host = page.locator('nodel-app nodel-toast-host');
    await host.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ id: 'rendered-close', message: 'Rendered close control', persistent: true }));
    await expect(host.locator('.nodel-toast-close')).toBeVisible();
  });

  test('real toggle, theme, disclosure and pulse widgets honor reduced motion while busy spinner remains animated', async ({ page }) => {
    await openCatalogue(page, 'Toggles');
    const themeThumb = page.locator('nodel-theme-toggle .nodel-theme-switch-thumb').first();
    const toggleThumb = page.locator('[data-catalogue-example*="toggle"] .nodel-toggle-thumb').first();
    await expect(themeThumb).toBeVisible();
    await expect(toggleThumb).toBeVisible();
    await openCatalogue(page, 'Collapse');
    const disclosureIcon = page.locator('nodel-collapse .nodel-collapse-icon svg').first();
    await expect(disclosureIcon).toBeAttached();

    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const target of [themeThumb, toggleThumb, disclosureIcon]) {
      await expect.poll(() => target.evaluate((element) => getComputedStyle(element).transitionDuration.split(',').map((value) => Number.parseFloat(value) || 0).every((duration) => duration === 0))).toBe(true);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const target of [themeThumb, toggleThumb, disclosureIcon]) {
      await expect.poll(() => target.evaluate((element) => getComputedStyle(element).transitionDuration.split(',').some((value) => Number.parseFloat(value) > 0))).toBe(true);
    }

    const releaseAction = await installDemoNode(page, true);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const logIcon = page.locator('nodel-log .nodel-log-icon').first();
    const formSection = page.locator('nodel-actsig details.nodel-actsig-section').first();
    await formSection.locator('summary').click();
    const form = formSection.locator('.nodel-actsig-form').first();
    await expect(logIcon).toBeVisible();
    await expect(form).toBeVisible();
    await logIcon.evaluate((element) => element.closest('.nodel-log-row')?.classList.add('is-pulsing'));
    await form.evaluate((element) => element.classList.add('is-pulsing'));
    expect(await logIcon.evaluate((element) => getComputedStyle(element).filter)).toContain('drop-shadow');
    expect(await form.locator('.nodel-actsig-form-icon').evaluate((element) => getComputedStyle(element).filter)).toContain('drop-shadow');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await logIcon.evaluate((element) => getComputedStyle(element).filter)).toBe('none');
    expect(await form.locator('.nodel-actsig-form-icon').evaluate((element) => getComputedStyle(element).filter)).toBe('none');

    await form.getByRole('button', { name: 'Call' }).click();
    const spinner = form.locator('.nodel-actsig-form-icon svg[data-icon="spinner"]');
    await expect(spinner).toBeVisible();
    expect(await spinner.evaluate((element) => getComputedStyle(element).animationName)).toContain('spin');
    releaseAction();
  });
});

test.describe('Unit B keyboard continuity and busy semantics', () => {
  test('mixed click and momentary phases always deliver the release after the click becomes busy', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('nodel-app').evaluate((app) => {
      app.insertAdjacentHTML('beforeend', '<nodel-button data-mixed-action actions="Arm:click;VolumeUp:press;VolumeStop:release">Volume</nodel-button>');
    });
    const button = page.locator('[data-mixed-action] button');
    await button.focus();
    await page.keyboard.down('Space');
    await expect.poll(() => fixture.counts.volumeUp).toBe(1);
    await button.evaluate((element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.up('Space');
    await expect.poll(() => fixture.counts.volumeStop).toBe(1);
    expect(fixture.counts.arm).toBe(1);
    fixture.releaseArm();
  });

  test('public action button stays natively enabled while busy, rejects re-entry, confirmation cancel and momentary input', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const host = page.locator('nodel-app');
    await host.evaluate((app) => {
      app.insertAdjacentHTML('beforeend', '<nodel-button data-busy-action action="Start">Run</nodel-button><nodel-button data-momentary-action actions="Pulse:press;Pulse:release">Momentary</nodel-button><nodel-button data-confirm-action action="Start" confirm>Confirm</nodel-button>');
    });
    const run = page.locator('[data-busy-action] button');
    await run.focus();
    await page.keyboard.press('Enter');
    expect(await run.evaluate((element) => (element as HTMLButtonElement).disabled)).toBe(false);
    await expect(run).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await page.locator('[data-momentary-action] button').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => fixture.counts.pulse).toBe(2);
    expect(fixture.counts.action).toBe(1);
    const next = page.locator('nodel-log input[type="search"]');
    await next.focus();
    fixture.releaseAction();
    await expect(run).not.toHaveAttribute('aria-disabled');
    await expect(next).toBeFocused();
    await expect.poll(() => run.evaluate((element) => element.matches(':disabled'))).toBe(false);

    const confirm = page.locator('[data-confirm-action] button');
    await confirm.click();
    await expect(page.locator('nodel-confirm-host .nodel-confirm-dialog')).toBeVisible();
    await page.locator('nodel-confirm-host').getByRole('button', { name: 'Cancel' }).click();
    expect(fixture.counts.action).toBe(1);
  });

  test('Call and Emit use real keyboard submits, busy Call is not natively disabled, and stale focus is not restored', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const actionForm = page.locator('nodel-actsig form[data-actsig-form-id]').filter({ has: page.getByRole('button', { name: 'Call' }) }).first();
    await expect(actionForm).toBeVisible();
    await actionForm.locator('details.nodel-schema-root-object > summary').click();
    await expect(actionForm.locator('input').first()).toBeVisible();
    const call = actionForm.getByRole('button', { name: 'Call' });
    await call.focus();
    await page.keyboard.press('Enter');
    expect(fixture.counts.action).toBe(0);
    await actionForm.locator('input').first().fill('ready');
    const argument = actionForm.locator('input').first();
    await argument.focus();
    await page.keyboard.press('Enter');
    await expect(call).toHaveAttribute('aria-busy', 'true');
    await expect(call).toHaveAttribute('aria-disabled', 'true');
    expect(await call.evaluate((element) => (element as HTMLButtonElement).disabled)).toBe(false);
    expect(await actionForm.locator('fieldset').evaluate((element) => (element as HTMLFieldSetElement).disabled)).toBe(true);
    await call.focus();
    await page.keyboard.press('Enter');
    expect(fixture.counts.action).toBe(1);
    const moved = page.locator('nodel-log input[type="search"]');
    await moved.focus();
    fixture.releaseAction();
    await expect(call).toHaveAttribute('aria-busy', 'false');
    await expect(moved).toBeFocused();

    const override = page.locator('nodel-actsig [data-actsig-override]');
    await override.check();
    const emit = page.getByRole('button', { name: 'Emit' }).first();
    await expect(emit).toBeEnabled();
    await emit.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(false);
    expect(fixture.counts.emit).toBe(1);
  });

  test('Call restores the argument field after Enter only when focus was lost to its disabled fieldset', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const actionForm = page.locator('nodel-actsig form[data-actsig-form-id]').filter({ has: page.getByRole('button', { name: 'Call' }) }).first();
    const argument = actionForm.locator('input').first();
    await expect(actionForm).toBeVisible();
    await actionForm.locator('details.nodel-schema-root-object > summary').click();
    await expect(argument).toBeVisible();
    await argument.fill('ready');
    await argument.focus();
    await page.keyboard.press('Enter');
    await expect(actionForm.getByRole('button', { name: 'Call' })).toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    fixture.releaseAction();
    await expect(argument).toBeFocused();
  });

  test('an older Alpha Call cannot restore focus lost to a newer Beta Call', async ({ page }) => {
    await installKeyboardNode(page);
    const releases = new Map<string, () => void>();
    for (const name of ['Alpha', 'Beta']) {
      const gate = new Promise<void>((resolve) => { releases.set(name, resolve); });
      await page.route(`**/nodes/Demo/REST/actions/${name}/call`, async (route) => {
        await gate;
        await route.fulfill({ json: {} });
      });
    }
    await page.route('**/nodes/Demo/REST/actions', (route) => route.fulfill({ json: Object.fromEntries(
      ['Alpha', 'Beta'].map((name) => [name, { name, schema: { type: 'object', properties: { value: { type: 'string', title: 'Value' } } } }])
    ) }));
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const call = (name: string) => page.locator(`button[type="submit"][title="${name}"]`);
    const argument = (name: string) => page.locator('nodel-actsig form').filter({ has: call(name) }).locator('fieldset input');
    for (const name of ['Alpha', 'Beta']) {
      const form = page.locator('nodel-actsig form').filter({ has: call(name) });
      await form.locator('details.nodel-schema-root-object > summary').click();
      await argument(name).fill(name);
      const request = page.waitForRequest(`**/nodes/Demo/REST/actions/${name}/call`);
      await argument(name).press('Enter');
      await request;
      await expect(call(name)).toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('body')).toBeFocused();
    }
    releases.get('Alpha')?.();
    await expect(call('Alpha')).toHaveAttribute('aria-busy', 'false');
    await expect(call('Beta')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('body')).toBeFocused({ timeout: 1000 });
    releases.get('Beta')?.();
    await expect(call('Beta')).toHaveAttribute('aria-busy', 'false');
    await expect(argument('Beta')).toBeFocused();
  });

  test('Params Save remains keyboard reachable during its single in-flight save', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    const params = page.locator('nodel-params');
    await page.locator('nodel-page[title="Config"] nodel-collapse[label="Parameters"] > details > summary').click();
    const save = params.locator('[data-params-form] button[type="submit"]');
    const room = params.locator('[data-params-form] input').first();
    await room.focus();
    await page.keyboard.press('Enter');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(await save.evaluate((element) => (element as HTMLButtonElement).disabled)).toBe(false);
    await save.evaluate((element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(fixture.counts.params).toBe(1);
    fixture.releaseParams();
    await expect(save).toHaveAttribute('aria-busy', 'false');
    await expect(room).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
  });

  test('Params does not reclaim focus after the user moves during a pending save', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    await page.locator('nodel-page[title="Config"] nodel-collapse[label="Parameters"] > details > summary').click();
    const params = page.locator('nodel-params');
    const room = params.locator('[data-params-form] input').first();
    await room.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => fixture.counts.params).toBe(1);
    const activity = page.locator('[data-nav-page-id="Activity"]');
    await activity.focus();
    await page.keyboard.press('Tab');
    const moved = page.locator('[data-nav-page-id="Config"]');
    await expect(moved).toBeFocused();
    fixture.releaseParams();
    await expect(params.locator('[data-params-form] button[type="submit"]')).toHaveAttribute('aria-busy', 'false');
    await expect(moved).toBeFocused();
  });

  test('Bindings Save and confirmed Revert focus the adjacent outcome status without stealing moved focus', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    const bindings = page.locator('nodel-bindings');
    const row = bindings.locator('[data-bindings-row-id]').first();
    const node = row.locator('[data-bindings-node]');
    await node.fill('Kitchen');
    const save = bindings.locator('[data-bindings-save]');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(save).toBeDisabled();
    await page.keyboard.press('Enter');
    expect(fixture.counts.bindings).toBe(1);
    fixture.releaseBindings();
    const status = bindings.locator('[data-bindings-outcome]');
    await expect(status).toBeFocused();
    await expect(status).toContainText('Saved');
    await page.waitForTimeout(2700);
    await expect(status).toBeFocused();
    await expect(status).toContainText('Saved');

    await node.fill('Other');
    const revert = bindings.locator('[data-bindings-revert]');
    await revert.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('nodel-confirm-host .nodel-confirm-dialog')).toBeVisible();
    await page.locator('nodel-confirm-host [data-confirm-action="confirm"]').click();
    await expect(status).toBeFocused();
    await expect(status).toContainText('Reverted 1 change');
    await expect(node).toHaveValue('Kitchen');
  });

  test('Bindings save completion does not steal focus moved elsewhere while the request is pending', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    const bindings = page.locator('nodel-bindings');
    const row = bindings.locator('[data-bindings-row-id]').first();
    await row.locator('[data-bindings-node]').fill('Kitchen');
    const save = bindings.locator('[data-bindings-save]');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => fixture.counts.bindings).toBe(1);
    const activity = page.locator('[data-nav-page-id="Activity"]');
    await activity.focus();
    await page.keyboard.press('Tab');
    const moved = page.locator('[data-nav-page-id="Config"]');
    await expect(moved).toBeFocused();
    fixture.releaseBindings();
    await expect(bindings.locator('[data-bindings-outcome]')).toContainText('Saved');
    await expect(moved).toBeFocused();
  });

  test('a failed Bindings Save returns focus to its re-enabled button', async ({ page }) => {
    const fixture = await installKeyboardNode(page, { bindings: true });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    const bindings = page.locator('nodel-bindings');
    await bindings.locator('[data-bindings-node]').first().fill('Kitchen');
    const save = bindings.locator('[data-bindings-save]');
    await save.press('Enter');
    await expect.poll(() => fixture.counts.bindings).toBe(1);
    await expect(save).toBeDisabled();
    fixture.releaseBindings();
    await expect(bindings.getByText('Bindings save failed')).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(save).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(bindings.locator('[data-bindings-revert]')).toBeFocused();
  });

  test('Editor Save and Delete move focus to the persistent outcome after successful operations', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('nodel-editor');
    await page.getByText('Recipe', { exact: true }).first().click();
    await expect(editor.locator('.cm-content')).toBeVisible();
    await editor.locator('[data-editor-file-picker]').selectOption({ index: 0 });
    const content = editor.locator('.cm-content');
    await content.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' edited');
    const save = editor.locator('[data-editor-save]');
    await expect(save).toBeEnabled();
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(save).toBeDisabled();
    await expect.poll(() => fixture.counts.save).toBe(1);
    fixture.releaseFileSave();
    const status = editor.locator('[data-editor-outcome]');
    await expect(status).toBeFocused();
    await expect(status).toContainText('Saved notes.txt');
    await page.waitForTimeout(3600);
    await expect(status).toBeFocused();
    await expect(status).toBeVisible();
    await expect(status).toContainText('Saved notes.txt');
    await page.keyboard.press('Tab');
    await expect(content).toBeFocused();
    await expect(status).toBeHidden();

    const deleteButton = editor.locator('[data-editor-delete]');
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('nodel-confirm-host .nodel-confirm-dialog')).toBeVisible();
    await page.locator('nodel-confirm-host [data-confirm-action="confirm"]').click();
    await expect.poll(() => fixture.counts.delete).toBe(1);
    fixture.releaseDelete();
    await expect(status).toBeFocused();
    await expect(status).toContainText('Deleted notes.txt');
  });

  test('Editor ignores a save completion after disconnect instead of reclaiming focus', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('nodel-editor');
    await page.getByText('Recipe', { exact: true }).first().click();
    await editor.locator('[data-editor-file-picker]').selectOption({ index: 0 });
    const content = editor.locator('.cm-content');
    await content.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' changed');
    const save = editor.locator('[data-editor-save]');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => fixture.counts.save).toBe(1);
    const outside = page.locator('nodel-log input[type="search"]');
    await outside.focus();
    const aborted = page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname.endsWith('/REST/files/save'));
    await editor.evaluate((element) => element.remove());
    fixture.releaseFileSave();
    await aborted;
    await expect(outside).toBeFocused();
  });

  test('Editor save completion does not steal focus moved outside while the request is pending', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('nodel-editor');
    await page.getByText('Recipe', { exact: true }).first().click();
    await editor.locator('[data-editor-file-picker]').selectOption({ index: 0 });
    const content = editor.locator('.cm-content');
    await content.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' moved');
    const save = editor.locator('[data-editor-save]');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => fixture.counts.save).toBe(1);
    const outside = page.locator('nodel-log input[type="search"]');
    await outside.focus();
    fixture.releaseFileSave();
    await expect(editor.locator('[data-editor-outcome]')).toContainText('Saved notes.txt');
    await expect(editor.locator('[data-editor-delete]')).toBeEnabled();
    await expect(outside).toBeFocused();
  });

  for (const moved of [false, true]) {
    test(`corrective Editor Save reacquires focus after confirmation only if still owned (moved: ${moved})`, async ({ page }) => {
      await installKeyboardNode(page);
      await page.clock.install();
      let script = 'pass';
      let writes = 0;
      let releaseWrite = () => {};
      const secondWrite = new Promise<void>((resolve) => { releaseWrite = resolve; });
      await page.route('**/nodes/Demo/REST/files/contents?path=script.py', (route) => route.fulfill({ contentType: 'text/plain', body: script }));
      await page.route('**/nodes/Demo/REST/script/save', async (route) => {
        writes += 1;
        if (writes === 2) await secondWrite;
        script = (route.request().postDataJSON() as { script: string }).script;
        await route.fulfill({ json: {} });
      });
      await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
      const editor = page.locator('nodel-editor');
      await page.getByText('Recipe', { exact: true }).first().click();
      const picker = editor.locator('[data-editor-file-picker]');
      await expect(picker.getByRole('option', { name: /^script\.py/ })).toBeAttached();
      await picker.selectOption(await picker.getByRole('option', { name: /^script\.py/ }).getAttribute('value') ?? '');
      const content = editor.locator('.cm-content');
      await expect(content).toHaveText('pass');
      await content.press('End');
      await page.keyboard.type(' # edited');
      const save = editor.locator('[data-editor-save]');
      await expect(save).toBeEnabled();
      await save.press('Enter');
      await expect(page.locator('.nodel-toast-message')).toContainText('script.py saved. Waiting for node reload');
      await page.clock.fastForward(30_000);
      await expect(page.locator('.nodel-toast-message')).toContainText('Reload was not confirmed');
      await expect(save).toBeEnabled();
      await save.press('Enter');
      const confirm = page.getByRole('button', { name: 'Save and reload' });
      await expect(confirm).toBeVisible();
      await confirm.press('Enter');
      await expect.poll(() => writes).toBe(2);
      await expect(save).toBeDisabled();
      const outside = page.locator('[data-nav-page-id="Activity"]');
      if (moved) {
        await outside.focus();
        await expect(outside).toBeFocused();
        // A newer focus owner may itself lose focus before the write finishes.
        await outside.blur();
        await expect(page.locator('body')).toBeFocused();
      }
      releaseWrite();
      const outcome = editor.locator('[data-editor-outcome]');
      await expect(outcome).toContainText('Saved script.py.');
      await expect(moved ? page.locator('body') : outcome).toBeFocused();
    });
  }

  test('a failed Editor Save returns focus to its re-enabled button', async ({ page }) => {
    const fixture = await installKeyboardNode(page, { save: true });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('nodel-editor');
    await page.getByText('Recipe', { exact: true }).first().click();
    await editor.locator('[data-editor-file-picker]').selectOption({ index: 0 });
    await editor.locator('.cm-content').press('End');
    await page.keyboard.type(' unsaved');
    const save = editor.locator('[data-editor-save]');
    await save.press('Enter');
    await expect.poll(() => fixture.counts.save).toBe(1);
    await expect(save).toBeDisabled();
    fixture.releaseFileSave();
    await expect(editor.locator('[data-editor-outcome]')).toContainText('File save failed');
    await expect(save).toBeEnabled();
    await expect(save).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(editor.locator('[data-editor-delete]')).toBeFocused();
  });

  test('a failed confirmed Editor Delete does not take focus back from navigation', async ({ page }) => {
    const fixture = await installKeyboardNode(page, { delete: true });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('nodel-editor');
    await page.getByText('Recipe', { exact: true }).first().click();
    await editor.locator('[data-editor-file-picker]').selectOption({ index: 0 });
    const deleteButton = editor.locator('[data-editor-delete]');
    await expect(deleteButton).toBeEnabled();
    await deleteButton.press('Enter');
    const confirm = page.locator('nodel-confirm-host [data-confirm-action="confirm"]');
    await expect(confirm).toBeVisible();
    await confirm.press('Enter');
    await expect.poll(() => fixture.counts.delete).toBe(1);
    const navigation = page.locator('[data-nav-page-id="Config"]');
    await navigation.focus();
    await expect(navigation).toBeFocused();
    fixture.releaseDelete();
    await expect(editor.locator('[data-editor-outcome]')).toContainText('File delete failed');
    await expect(deleteButton).toBeEnabled();
    // Check after the outcome's deferred focus work, not just the HTTP failure.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await expect(navigation).toBeFocused();
  });
});

test.describe('Unit C announcements and concise action errors', () => {
  test('no-build node UI keeps the authored toast shadow and 8px between two notices', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Authored shadow is checked in light and dark desktop Chromium.');
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const app = page.locator('nodel-app');
    await expect(app.locator('nodel-description .nodel-description-toggle')).toBeVisible();
    await app.evaluate((element) => {
      element.style.setProperty('--nodel-shadow-popover', '0 3px 7px 1px rgb(12 34 56)');
      for (const message of ['First stacked notice', 'Second stacked notice']) {
        element.dispatchEvent(new CustomEvent('nodel-toast', { bubbles: true, detail: { message, persistent: true } }));
      }
    });
    const notices = app.locator('.nodel-toast');
    await expect(notices).toHaveCount(2);
    await expect(notices.first()).toContainText('First stacked notice');
    await expect(notices.last()).toContainText('Second stacked notice');
    expect(await notices.evaluateAll(([first, second]) => ({
      shadows: [first!, second!].map((element) => getComputedStyle(element).boxShadow),
      gap: second!.getBoundingClientRect().top - first!.getBoundingClientRect().bottom
    }))).toEqual({ shadows: Array(2).fill('rgb(12, 34, 56) 0px 3px 7px 1px'), gap: 8 });
  });

  test('keeps toast live regions mounted and renders concise HTTP errors with escaped raw diagnostics', async ({ page }) => {
    const traceback = 'org.python.core.PyException: Traceback (most recent call last):\n  File "recipe.py", line 7, in run\nValueError: bad value';
    const diagnostics = [
      { summary: 'bad value', body: JSON.stringify({ error: 'RuntimeException', message: traceback, cause: '<img src=x onerror=boom>', stackTrace: traceback }) },
      { summary: 'permission denied', body: JSON.stringify({ error: 'RuntimeException', message: 'permission denied' }) },
      { summary: 'final reason', body: JSON.stringify({
        error: 'RuntimeException', cause: { message: '<img src=x onerror=boom>' }, message: `${'trace line\n'.repeat(1100)}ValueError: final reason`
      }) }
    ];
    let errorBody = '';
    await installDemoNode(page);
    await page.route('**/nodes/Demo/REST/actions/Start/call', (route) => route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: errorBody
    }));
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const app = page.locator('nodel-app');
    await app.evaluate((element) => element.append(document.createElement('nodel-toast-host')));
    const host = app.locator('nodel-toast-host').first();
    const polite = host.locator('[data-toast-announcer="polite"]');
    const assertive = host.locator('[data-toast-announcer="assertive"]');
    await expect(polite).toBeAttached();
    await expect(assertive).toBeAttached();
    await expect(polite).toHaveAttribute('aria-live', 'polite');
    await expect(assertive).toHaveAttribute('aria-live', 'assertive');
    await host.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ message: 'Notice', persistent: true }));
    await expect(polite).toHaveText('Notice');
    await app.evaluate((element) => element.dispatchEvent(new CustomEvent('nodel-params-saved', { bubbles: true, detail: { payload: { unchanged: true } } })));
    await expect(host.locator('.nodel-toast-message').filter({ hasText: 'Parameters saved' })).toBeAttached();
    await expect(polite).toHaveText('Notice');

    await page.locator('nodel-actsig details.nodel-actsig-section').first().locator('summary').click();
    const form = page.locator('nodel-actsig form[data-actsig-form-id]').filter({ has: page.getByRole('button', { name: 'Call' }) }).first();
    const feedback = form.locator('[data-actsig-feedback]');
    await expect(feedback).toBeAttached();
    await expect(feedback).toHaveAttribute('aria-live', 'assertive');
    const details = feedback.locator('details');
    const disclosure = details.getByText('Technical details', { exact: true });
    for (const { body, summary } of diagnostics) {
      errorBody = body;
      await form.getByRole('button', { name: 'Call' }).click();
      await expect(feedback.locator('.nodel-alert')).toHaveText(summary);
      await expect(disclosure).toBeVisible();
      await expect(details).not.toHaveAttribute('open');
      await disclosure.click();
      const pre = details.locator('pre');
      await expect(pre).toBeVisible();
      expect(await pre.textContent()).toBe(body.slice(0, 8000));
      await expect(form.locator('img')).toHaveCount(0);
      await disclosure.click();
    }
  });
});

test.describe('Unit D Params workbench continuity', () => {
  const beforeRestart = '2026-01-01T00:00:00.000Z';
  const afterRestart = '2026-01-01T00:00:01.000Z';

  test('an already-in-flight Bindings POST disqualifies a later Params reload acknowledgement', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    let observeRestart = () => {};
    const timestampGate = new Promise<void>((resolve) => { observeRestart = resolve; });
    await page.route('**/nodes/Demo/REST/hasRestarted*', async (route) => {
      const previous = new URL(route.request().url()).searchParams.get('timestamp');
      if (previous === beforeRestart) await timestampGate;
      await route.fulfill({ json: { timestamp: previous ? afterRestart : beforeRestart } });
    });
    const baseline = page.waitForResponse((response) => response.url().includes('/REST/hasRestarted'));
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await baseline;
    await page.locator('[data-nav-page-id="Config"]').click();
    const bindings = page.locator('nodel-bindings');
    const bindingsSave = bindings.locator('[data-bindings-save]');
    await bindings.locator('[data-bindings-node]').first().fill('Kitchen');
    await bindingsSave.press('Enter');
    await expect.poll(() => fixture.counts.bindings).toBe(1);
    await expect(bindingsSave).toHaveText('Saving...');

    const params = page.locator('nodel-params');
    const save = params.locator('button[type="submit"]');
    const outcome = params.locator('[data-params-outcome]');
    await page.locator('nodel-collapse[label="Parameters"] > details > summary').click();
    await params.locator('[data-schema-field-input]').fill('Study');
    await save.press('Enter');
    await expect.poll(() => fixture.counts.params).toBe(1);
    fixture.releaseParams();
    await expect(outcome).toHaveText('Saved');

    const changedTimestamp = page.waitForResponse((response) => new URL(response.url()).searchParams.get('timestamp') === beforeRestart);
    observeRestart();
    expect(await (await changedTimestamp).json()).toEqual({ timestamp: afterRestart });
    await expect(page.locator('.nodel-toast-message').filter({ hasText: 'Unsaved changes were preserved' })).toBeVisible();
    await expect(bindingsSave).toHaveText('Saving...');
    await expect(outcome).not.toContainText('node reloaded');
    await expect(save).toBeFocused(); // the restart also rebuilt the focused Params Save
    fixture.releaseBindings();
    await expect(bindings.locator('[data-bindings-outcome]')).toHaveText('Saved');
  });

  test('a focused Params outcome survives its verified reload and still announces the preserved Bindings draft', async ({ page }) => {
    const fixture = await installKeyboardNode(page);
    let observeRestart = () => {};
    const timestampGate = new Promise<void>((resolve) => { observeRestart = resolve; });
    let sampling = false;
    let sampled = false;
    await page.route('**/nodes/Demo/REST/hasRestarted*', async (route) => {
      const previous = new URL(route.request().url()).searchParams.get('timestamp');
      if (previous === beforeRestart) {
        await timestampGate;
        if (route.request().failure()) return;
      } else if (sampling) sampled = true;
      await route.fulfill({ json: { timestamp: previous ? afterRestart : beforeRestart } });
    });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    await page.locator('nodel-bindings [data-bindings-node]').first().fill('Unsaved destination');
    const params = page.locator('nodel-params');
    await page.locator('nodel-collapse[label="Parameters"] > details > summary').click();
    sampling = true;
    await params.locator('button[type="submit"]').press('Enter');
    await expect.poll(() => fixture.counts.params).toBe(1);
    fixture.releaseParams();
    const outcome = params.locator('[data-params-outcome]');
    await expect(outcome).toHaveText('Saved');
    const previous = await outcome.elementHandle();
    await outcome.focus();
    await expect.poll(() => sampled).toBe(true);
    observeRestart();
    await expect(outcome).toHaveText('Saved · node reloaded');
    expect(await previous?.evaluate((element) => element.isConnected)).toBe(false);
    await expect(outcome).toBeFocused();
    await expect(page.locator('[data-toast-announcer="polite"]')).toContainText('Node reloaded. Unsaved changes were preserved.');
    await expect(page.locator('[data-toast-announcer="polite"]')).toContainText('Unsaved binding changes were preserved');
    await expect(page.locator('nodel-bindings [data-bindings-node]').first()).toHaveValue('Unsaved destination');
  });

  test('keeps Parameters and nested Room open, field focused, scroll stable, and saved values through a mocked backend reload', async ({ page }, testInfo) => {
    await installDemoNode(page);
    const backend = { room: { name: 'Kitchen' } };
    let reloadGate: Promise<void> | null = null;
    let releaseReload = () => {};
    let releaseParamsSave = () => {};
    const paramsSaveGate = new Promise<void>((resolve) => { releaseParamsSave = resolve; });
    let releaseTimestamp = () => {};
    const timestampGate = new Promise<void>((resolve) => { releaseTimestamp = resolve; });
    let saved = false;
    let releaseSample = () => {};
    const sampleGate = new Promise<void>((resolve) => { releaseSample = resolve; });
    let sampledAfterSave = false;
    let freshPollStarted = false;
    await page.route('**/nodes/Demo/REST/hasRestarted*', async (route) => {
      const watching = new URL(route.request().url()).searchParams.has('timestamp');
      if (watching) {
        if (sampledAfterSave) freshPollStarted = true;
        await timestampGate;
      } else if (saved) {
        sampledAfterSave = true;
        await sampleGate; // Success and focus restoration must not wait for this reply.
      }
      await route.fulfill({ json: { timestamp: watching ? afterRestart : beforeRestart } });
    });
    await page.route('**/nodes/Demo/REST/params/schema', async (route) => {
      if (reloadGate) await reloadGate;
      await route.fulfill({ json: {
        type: 'object', properties: { room: { type: 'object', title: 'Room', properties: { name: { type: 'string', title: 'Name' } } } }
      } });
    });
    await page.route('**/nodes/Demo/REST/params', async (route) => {
      if (reloadGate) await reloadGate;
      await route.fulfill({ json: structuredClone(backend) });
    });
    await page.route('**/nodes/Demo/REST/params/save', async (route) => {
      Object.assign(backend, route.request().postDataJSON() as typeof backend);
      saved = true;
      await paramsSaveGate;
      await route.fulfill({ json: {} });
    });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    const params = page.locator('nodel-params');
    const outer = page.locator('nodel-page[title="Config"] nodel-collapse[label="Parameters"] > details');
    await outer.locator('summary').first().click();
    const room = params.locator('details.nodel-schema-nested').filter({ hasText: 'Room' });
    await room.locator('summary').click();
    const name = room.locator('[data-schema-field-input]');
    await name.fill('Study');
    await name.focus();
    await page.evaluate(() => {
      document.documentElement.style.minHeight = '200vh';
      window.scrollTo(0, 120);
    });
    const scrollBefore = await page.evaluate(() => window.scrollY);
    expect(scrollBefore).toBeGreaterThan(0);
    const save = params.locator('[data-params-form] button[type="submit"]');
    const readSaveAppearance = () => save.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor, border: style.borderColor, color: style.color, opacity: style.opacity, filter: style.filter,
        hovered: element.matches(':hover'), active: element.matches(':active'), focused: element.matches(':focus')
      };
    });
    // Submit from the focused field so the resting Save is compared with the
    // resting busy Save, without introducing a pointer hover/press transition.
    await page.mouse.move(2, 2);
    const saveStyleBefore = await readSaveAppearance();
    expect(saveStyleBefore).toMatchObject({ hovered: false, active: false, focused: false });
    await expect(name).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(save).toHaveAttribute('aria-busy', 'true');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toHaveJSProperty('disabled', false);
    const saveStyleWhileBusy = await readSaveAppearance();
    expect(saveStyleWhileBusy).toEqual(saveStyleBefore);
    if (testInfo.project.name === 'chromium-forced-colors') {
      expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
      const systemColors = await save.evaluate((element) => {
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute; visibility:hidden; forced-color-adjust:none; background:Highlight; color:HighlightText';
        element.append(probe);
        const style = getComputedStyle(probe);
        const colors = { background: style.backgroundColor, border: style.backgroundColor, color: style.color };
        probe.remove();
        return colors;
      });
      expect(saveStyleWhileBusy).toMatchObject({ ...systemColors, opacity: '1', filter: 'none' });
    }
    releaseParamsSave();
    await expect(params.locator('[data-params-outcome]')).toHaveText('Saved');
    await name.focus();
    const previousId = await name.getAttribute('id');
    reloadGate = new Promise<void>((resolve) => { releaseReload = resolve; });

    await expect.poll(() => sampledAfterSave).toBe(true);
    releaseSample();
    await expect.poll(() => freshPollStarted).toBe(true);
    releaseTimestamp();
    await expect(params.locator('[data-params-form]')).toHaveAttribute('aria-busy', 'true');
    await expect(name).toBeVisible();
    await expect(params).not.toContainText('Loading parameters');
    await expect(outer).toHaveAttribute('open');
    await expect(room).toHaveAttribute('open');
    await expect(name).toHaveValue('Study');
    releaseReload();
    reloadGate = null;
    await expect.poll(() => params.locator('[data-params-outcome]').textContent()).toBe('Saved · node reloaded');
    await expect(params.locator('[data-params-form]')).toHaveAttribute('aria-busy', 'false');
    const refreshedName = room.locator('[data-schema-field-input]');
    await expect(refreshedName).toBeFocused();
    expect(await refreshedName.getAttribute('id')).not.toBe(previousId);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    expect(backend).toEqual({ room: { name: 'Study' } });

    await expect(page.locator('nodel-toast-host .nodel-toast-message').filter({ hasText: 'Node reloaded. View is up to date.' })).toHaveText('Node reloaded. View is up to date.');
    await expect(page.locator('nodel-toast-host [data-toast-announcer="polite"]')).not.toHaveText('Node reloaded. View is up to date.');

    reloadGate = new Promise<void>((resolve) => { releaseReload = resolve; });
    await page.locator('nodel-app').evaluate((app) => (app as HTMLElement & { handleNodeRestart: (detail: object) => void }).handleNodeRestart({ previousTimestamp: 'after', timestamp: 'after-2' }));
    await expect(params.locator('[data-params-form]')).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => window.scrollTo(0, 220));
    await room.locator('summary').click();
    const outside = page.locator('[data-nav-page-id="Config"]');
    await outside.evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
    await expect(outside).toBeFocused();
    const movedScroll = await page.evaluate(() => window.scrollY);
    await expect(room).not.toHaveAttribute('open');
    releaseReload();
    reloadGate = null;
    await expect(params.locator('[data-params-form]')).toHaveAttribute('aria-busy', 'false');
    await expect(room).not.toHaveAttribute('open');
    await expect(outside).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(movedScroll);
  });

  for (const competingWrite of ['script', 'bindings', 'second Params host', 'delayed pre-save'] as const) {
    test(`does not attribute a ${competingWrite} reload to the Params save`, async ({ page }) => {
      await installDemoNode(page);
      let serverTimestamp = beforeRestart;
      let saving = false;
      let firstSaveRequest = () => {};
      const requestArrived = new Promise<void>((resolve) => { firstSaveRequest = resolve; });
      let releaseRequest = () => {};
      const restartBeforeWrite = new Promise<void>((resolve) => { releaseRequest = resolve; });
      let pollCaptured = () => {};
      const captured = new Promise<void>((resolve) => { pollCaptured = resolve; });
      let releaseTimestamp = () => {};
      const timestampGate = new Promise<void>((resolve) => { releaseTimestamp = resolve; });
      await page.route('**/nodes/Demo/REST/hasRestarted*', async (route) => {
        const previous = new URL(route.request().url()).searchParams.get('timestamp');
        if (previous === beforeRestart) {
          pollCaptured();
          await timestampGate;
        }
        const timestamp = previous ? afterRestart : serverTimestamp;
        if (!previous && saving && competingWrite === 'delayed pre-save') {
          // A pre-write GET, if reintroduced, samples old and delivers late.
          // A post-success GET necessarily samples the already restarted server.
          firstSaveRequest();
          await restartBeforeWrite;
        }
        await route.fulfill({ json: { timestamp } });
      });
      await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: {
        type: 'object', properties: { room: { type: 'string', title: 'Room' } }
      } }));
      let backend = { room: 'Kitchen' };
      await page.route('**/nodes/Demo/REST/params', (route) => route.fulfill({ json: backend }));
      await page.route('**/nodes/Demo/REST/params/save', async (route) => {
        if (competingWrite === 'delayed pre-save') {
          firstSaveRequest();
          await restartBeforeWrite;
        }
        backend = route.request().postDataJSON() as typeof backend;
        await route.fulfill({ json: {} });
      });
      await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
      await page.locator('[data-nav-page-id="Config"]').click();
      const params = page.locator('nodel-params').first();
      await page.locator('nodel-collapse[label="Parameters"] > details > summary').click();
      const input = params.locator('[data-schema-field-input]');
      const outcome = params.locator('[data-params-outcome]');
      await input.fill('Study');
      if (competingWrite === 'delayed pre-save') await captured;
      saving = true;
      const click = params.locator('button[type="submit"]').click();
      if (competingWrite === 'delayed pre-save') {
        await requestArrived;
        serverTimestamp = afterRestart;
        releaseRequest();
      }
      await click;
      await expect(outcome).toHaveText('Saved');
      // Record any transient false announcement rather than racing the 4 s status expiry.
      await outcome.evaluate((element) => {
        const current = element.closest('nodel-params')!;
        const observer = new MutationObserver(() => {
          if (current.querySelector('[data-params-outcome]')?.textContent?.includes('node reloaded')) {
            current.setAttribute('data-test-false-reload', 'true');
          }
        });
        observer.observe(current, { subtree: true, childList: true, characterData: true });
      });
      const before = await input.getAttribute('id');

      if (competingWrite === 'script') {
        await page.locator('nodel-editor').evaluate((editor) => {
          editor.dispatchEvent(new CustomEvent('nodel-editor-file-saved', { bubbles: true, detail: { path: 'script.py' } }));
          const app = editor.closest('nodel-app') as HTMLElement & { handleNodeRestartEvent: (event: object) => void };
          app.handleNodeRestartEvent({
            type: 'expected-confirmed',
            expectation: { id: 67, generation: 67, state: 'refreshing', baselineTimestamp: 'before' },
            detail: { previousTimestamp: 'before', timestamp: 'after' }
          });
        });
      } else {
        if (competingWrite === 'bindings') {
          await page.locator('nodel-bindings').evaluate((bindings) => bindings.dispatchEvent(new CustomEvent('nodel-bindings-saved', {
            bubbles: true, detail: { payload: { actions: {}, events: {} } }
          })));
        } else if (competingWrite === 'second Params host') {
          await params.evaluate((element) => element.after(document.createElement('nodel-params')));
          const second = page.locator('nodel-params').nth(1);
          await second.locator('[data-schema-field-input]').fill('Bedroom');
          await second.locator('button[type="submit"]').click();
          await expect(second.locator('[data-params-outcome]')).toHaveText('Saved');
        }
        releaseTimestamp();
      }
      await expect.poll(() => input.getAttribute('id')).not.toBe(before);
      await expect(params.locator('[data-params-form]')).toHaveAttribute('aria-busy', 'false');
      await expect(params).not.toHaveAttribute('data-test-false-reload');
      await expect(outcome).not.toContainText('node reloaded');
      releaseTimestamp();
    });
  }

  test('restores the nullable value or presence control focused during the pending refresh', async ({ page }) => {
    await installDemoNode(page);
    let gate = Promise.resolve();
    await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: {
      type: 'object', properties: { name: { type: 'string' }, optional: { type: [{ type: 'string' }, { type: 'null' }] } }
    } }));
    await page.route('**/nodes/Demo/REST/params', async (route) => {
      await gate;
      await route.fulfill({ json: { name: 'First', optional: 'Present' } });
    });
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    await page.locator('nodel-collapse[label="Parameters"] > details > summary').click();
    const params = page.locator('nodel-params');
    const form = params.locator('[data-params-form]');
    const first = params.locator('[data-schema-field-input]').first();
    const nullable = params.locator('.nodel-schema-field').filter({ has: page.locator('[data-schema-presence]') });
    for (const role of ['data-schema-field-input', 'data-schema-presence']) {
      await first.focus();
      const target = nullable.locator(`[${role}]`);
      const oldId = await target.getAttribute('id');
      let release = () => {};
      gate = new Promise<void>((resolve) => { release = resolve; });
      await params.evaluate((element) => {
        void (element as HTMLElement & { refreshAfterRestart: () => Promise<unknown> }).refreshAfterRestart();
      });
      await expect(form).toHaveAttribute('aria-busy', 'true');
      await target.focus();
      await expect(target).toBeFocused();
      release();
      await expect(form).toHaveAttribute('aria-busy', 'false');
      expect(await target.getAttribute('id')).not.toBe(oldId);
      await expect(target).toBeFocused();
    }
  });

  test('shows visible Arguments fallback and carries only narrow passive frames', async ({ page }, testInfo) => {
    await installDemoNode(page);
    await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: { type: 'object', properties: {
      parent: { type: 'object', title: 'Parent', properties: { child: { type: 'object', title: 'Child', properties: { grandchild: { type: 'object', title: 'Grandchild', properties: { value: { type: 'string' } } } } } } }
    } } }));
    await page.route('**/nodes/Demo/REST/params', (route) => route.fulfill({ json: { parent: { child: { grandchild: { value: 'value' } } } } }));
    await page.route('**/nodes/Demo/REST/actions', (route) => route.fulfill({ json: {
      Start: { name: 'Start', schema: { type: 'object', properties: { room: { type: 'object', properties: { nested: { type: 'object', properties: { name: { type: 'string' } } } } } } } }
    } }));
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const action = page.locator('nodel-actsig form[data-actsig-form-id]').first();
    const args = action.locator('details.nodel-schema-root-object');
    await expect(args.locator('summary')).toContainText('Arguments');
    await expect(args.locator('summary')).toHaveAccessibleName(/Arguments/);
    if (testInfo.project.name === 'chromium-forced-colors') {
      const forcedBorderColor = await args.evaluate((element) => getComputedStyle(element).borderTopColor);
      expect(forcedBorderColor).not.toBe('rgba(0, 0, 0, 0)');
      await expect(args.locator('summary')).toBeVisible();
      await args.locator('summary').focus();
      await expect(args.locator('summary')).toBeFocused();
    } else {
      await expect(args).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    }
    await args.locator('summary').click();
    const paramsSchema = page.locator('nodel-params');
    await page.locator('[data-nav-page-id="Config"]').click();
    await page.locator('nodel-page[title="Config"] nodel-collapse[label="Parameters"] summary').first().click();
    const parent = paramsSchema.locator('details.nodel-schema-nested').filter({ hasText: 'Parent' });
    const parentBorder = await parent.evaluate((element) => getComputedStyle(element).borderTopColor);
    expect(parentBorder).not.toBe('rgba(0, 0, 0, 0)');
    await parent.locator('summary').click();
    const child = parent.locator(':scope > .nodel-collapse-content > .nodel-schema-field > details.nodel-schema-nested');
    expect(await child.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe('rgba(0, 0, 0, 0)');
    await child.locator('summary').click();
    const grandchild = child.locator('details.nodel-schema-nested').filter({ hasText: 'Grandchild' });
    if (testInfo.project.name === 'chromium-forced-colors') {
      expect(await grandchild.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe('rgba(0, 0, 0, 0)');
    } else {
      await expect(grandchild).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    }
    expect(await child.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe('rgba(0, 0, 0, 0)');

    const nestedAction = action.locator('details.nodel-schema-nested').filter({ hasText: 'Room' });
    const nestedActionBorder = await nestedAction.evaluate((element) => getComputedStyle(element).borderTopColor);
    expect(nestedActionBorder).not.toBe('rgba(0, 0, 0, 0)');
    await page.locator('[data-nav-page-id="Activity"]').click();
    await nestedAction.locator('summary').click();
    const leafAction = nestedAction.locator('details.nodel-schema-nested');
    expect(await leafAction.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe('rgba(0, 0, 0, 0)');
  });
});

test.describe('Unit F theme, disabled actions, sizing, and hit targets', () => {
  test('theme canvas and disabled solid states change only in light mode while inset surfaces stay pinned', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Theme and disabled-value snapshots run in light and dark Chromium.');
    await openCatalogue(page, 'Buttons');
    await page.evaluate(() => {
      const fixture = document.createElement('section');
      fixture.dataset.unitF = '';
      fixture.innerHTML = `
        <button class="nodel-button nodel-button-primary" data-primary disabled>Primary</button>
        <button class="nodel-button nodel-button-danger is-disabled" data-danger>Danger</button>
        <button class="nodel-button nodel-button-primary" data-aria aria-disabled="true">ARIA</button>
        <button class="nodel-button nodel-button-primary is-busy" data-busy aria-disabled="true">Busy</button>
        <button class="nodel-button nodel-button-primary" data-enabled>Enabled solid</button>
        <button class="nodel-button nodel-button-primary nodel-button-soft" data-soft disabled>Soft</button>
        <button class="nodel-button nodel-button-primary nodel-button-outline" data-outline disabled>Outline</button>
        <button class="nodel-button nodel-button-primary nodel-button-soft" data-soft-aria aria-disabled="true">Soft ARIA</button>
        <button class="nodel-button nodel-button-primary nodel-button-outline" data-outline-aria aria-disabled="true">Outline ARIA</button>
        <button class="nodel-button nodel-button-primary nodel-button-ghost" data-ghost disabled>Ghost</button>
        <button class="nodel-button nodel-button-primary nodel-button-link" data-link disabled>Link</button>
        <button class="nodel-button" data-standard>Standard</button>
        <button class="nodel-button nodel-button-compact" data-compact-button>Compact</button>
        <div class="nodel-card" data-card>Card</div>
        <input class="nodel-field" data-field value="Field">
        <textarea class="nodel-field" data-textarea style="height:25px">Text</textarea>
        <textarea class="nodel-field nodel-field-compact" data-compact-textarea style="height:25px">Compact text</textarea>
        <input class="nodel-field nodel-field-compact" data-compact value="Compact">
      `;
      document.body.append(fixture);
    });
    const styles = await page.locator('[data-unit-f]').evaluate((root) => {
      const read = (selector: string) => {
        const element = root.querySelector<HTMLElement>(selector)!;
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, border: style.borderColor, color: style.color, opacity: style.opacity, filter: style.filter };
      };
      const box = (selector: string) => root.querySelector<HTMLElement>(selector)!.getBoundingClientRect().height;
      const card = root.querySelector<HTMLElement>('[data-card]')!;
      const textarea = (selector: string) => {
        const style = getComputedStyle(root.querySelector<HTMLElement>(selector)!);
        return { height: box(selector), padding: style.padding, background: style.backgroundColor, border: style.borderTop, minHeight: style.minHeight };
      };
      return {
        primary: read('[data-primary]'), danger: read('[data-danger]'), aria: read('[data-aria]'), busy: read('[data-busy]'),
        soft: read('[data-soft]'), outline: read('[data-outline]'), ghost: read('[data-ghost]'), link: read('[data-link]'),
        cardBackground: getComputedStyle(card).backgroundColor, fieldBackground: read('[data-field]').background,
        fieldHeight: box('[data-field]'), compactHeight: box('[data-compact]'), standardButtonHeight: box('[data-standard]'), compactButtonHeight: box('[data-compact-button]'),
        fieldMinHeight: getComputedStyle(root.querySelector<HTMLElement>('[data-field]')!).minHeight,
        compactMinHeight: getComputedStyle(root.querySelector<HTMLElement>('[data-compact]')!).minHeight,
        textarea: textarea('[data-textarea]'), compactTextarea: textarea('[data-compact-textarea]'),
        body: getComputedStyle(document.body).backgroundColor,
        insetToken: getComputedStyle(document.documentElement).getPropertyValue('--nodel-bg').trim()
      };
    });
    const dark = testInfo.project.name === 'chromium-dark-desktop';
    if (dark) {
      expect(styles.body).toBe('rgb(9, 9, 9)');
      expect(styles.insetToken).toBe('23 23 23');
      expect(styles.cardBackground).toBe('rgb(32, 32, 32)');
      expect(styles.primary).toMatchObject({ background: 'rgb(14, 165, 233)', border: 'rgb(14, 165, 233)', color: 'rgb(23, 23, 23)', opacity: '0.55', filter: 'none' });
      expect(styles.danger).toMatchObject({ background: 'rgb(239, 68, 68)', color: 'rgb(23, 23, 23)', opacity: '0.55' });
    } else {
      expect(styles.body).toBe('rgb(250, 250, 250)');
      expect(styles.primary).toMatchObject({ background: 'rgb(238, 238, 238)', border: 'rgb(212, 212, 212)', color: 'rgb(82, 82, 82)', opacity: '1', filter: 'none' });
      expect(styles.danger).toMatchObject({ background: 'rgb(238, 238, 238)', border: 'rgb(212, 212, 212)', color: 'rgb(82, 82, 82)', opacity: '1', filter: 'none' });
      expect(styles.aria).toMatchObject({ background: 'rgb(238, 238, 238)', opacity: '1' });
      expect(styles.busy.opacity).toBe('0.72');
      expect(styles.fieldBackground).toBe('rgb(255, 255, 255)');
    }
    expect(styles.fieldHeight).toBe(44);
    expect(styles.compactHeight).toBe(36);
    expect(styles.standardButtonHeight).toBe(44);
    expect(styles.compactButtonHeight).toBe(36);
    const textareaStyle = {
      height: 25,
      background: dark ? 'rgb(48, 48, 48)' : 'rgb(255, 255, 255)',
      border: dark ? '1px solid rgb(163, 163, 163)' : '1px solid rgb(115, 115, 115)',
      minHeight: '0px'
    };
    expect(styles.textarea).toEqual({ ...textareaStyle, padding: '8px 12px' });
    expect(styles.compactTextarea).toEqual({ ...textareaStyle, padding: '4px 8px' });
    expect(styles.soft).toMatchObject(dark
      ? { background: 'rgba(56, 189, 248, 0.1)', border: 'rgba(56, 189, 248, 0.28)', color: 'rgb(56, 189, 248)', opacity: '0.55' }
      : { background: 'rgba(7, 89, 133, 0.1)', border: 'rgba(7, 89, 133, 0.28)', color: 'rgb(7, 89, 133)', opacity: '0.55' });
    expect(styles.outline).toMatchObject(dark
      ? { background: 'rgba(56, 189, 248, 0.05)', border: 'rgba(56, 189, 248, 0.65)', color: 'rgb(56, 189, 248)', opacity: '0.55' }
      : { background: 'rgba(7, 89, 133, 0.05)', border: 'rgba(7, 89, 133, 0.65)', color: 'rgb(7, 89, 133)', opacity: '0.55' });
    expect(styles.ghost).toMatchObject(dark
      ? { background: 'rgb(48, 48, 48)', border: 'rgba(0, 0, 0, 0)', color: 'rgb(229, 229, 229)', opacity: '0.55' }
      : { background: 'rgb(238, 238, 238)', border: 'rgba(0, 0, 0, 0)', color: 'rgb(23, 23, 23)', opacity: '0.55' });
    expect(styles.link).toMatchObject(dark
      ? { background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', color: 'rgb(56, 189, 248)', opacity: '0.55' }
      : { background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', color: 'rgb(7, 89, 133)', opacity: '0.55' });
    expect(styles.fieldMinHeight).toBe('44px');
    expect(styles.compactMinHeight).toBe('36px');
    if (!dark) {
      const ratio = await page.locator('[data-unit-f] [data-primary]').evaluate((element) => {
        const parse = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const luminance = (color: number[]) => {
          const [r, g, b] = color.map((channel) => {
            const normalized = channel! / 255;
            return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const style = getComputedStyle(element);
        const [foreground, background] = [luminance(parse(style.color)), luminance(parse(style.backgroundColor))].sort((a, b) => b - a);
        return (foreground! + 0.05) / (background! + 0.05);
      });
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    const primary = page.locator('[data-unit-f] [data-primary]');
    await primary.hover();
    await page.mouse.down();
    const afterPointer = await primary.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      filter: getComputedStyle(element).filter,
      opacity: getComputedStyle(element).opacity
    }));
    await page.mouse.up();
    if (!dark) expect(afterPointer).toMatchObject({ background: 'rgb(238, 238, 238)', filter: 'none', opacity: '1' });

    const ariaDisabled = page.locator('[data-unit-f] [data-aria]');
    await ariaDisabled.hover();
    await page.mouse.down();
    const disabledPointerState = await ariaDisabled.evaluate((element) => ({ background: getComputedStyle(element).backgroundColor, filter: getComputedStyle(element).filter, opacity: getComputedStyle(element).opacity }));
    await page.mouse.up();
    expect(disabledPointerState).toMatchObject(dark
      ? { background: 'rgb(14, 165, 233)', filter: 'none', opacity: '0.55' }
      : { background: 'rgb(238, 238, 238)', filter: 'none', opacity: '1' });

    for (const selector of ['[data-soft-aria]', '[data-outline-aria]']) {
      const disabledVariant = page.locator(`[data-unit-f] ${selector}`);
      const before = await disabledVariant.evaluate((element) => ({ background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderColor, color: getComputedStyle(element).color, filter: getComputedStyle(element).filter }));
      await disabledVariant.hover();
      await page.mouse.down();
      const after = await disabledVariant.evaluate((element) => ({ background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderColor, color: getComputedStyle(element).color, filter: getComputedStyle(element).filter }));
      await page.mouse.up();
      expect(after).toEqual(before);
    }

    const enabled = page.locator('[data-unit-f] [data-enabled]');
    await enabled.hover();
    expect(await enabled.evaluate((element) => getComputedStyle(element).filter)).toBe(dark ? 'brightness(1.05)' : 'brightness(0.95)');
    await enabled.evaluate((element) => { element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await page.mouse.down();
    expect(await enabled.evaluate((element) => getComputedStyle(element).filter)).toBe(dark ? 'brightness(1.1)' : 'brightness(0.9)');
    await page.mouse.up();
  });

  test('keeps multiline Params fields on their original surface and schema minimums', async ({ page }, testInfo) => {
    test.skip(!isDesktopTheme(testInfo), 'Frozen field styles are pinned in light and dark desktop Chromium.');
    await installDemoNode(page);
    await page.route('**/nodes/Demo/REST/params/schema', (route) => route.fulfill({ json: { type: 'object', properties: {
      notes: { type: 'string', title: 'Notes', format: 'long' },
      settings: { title: 'Settings' }
    } } }));
    await page.route('**/nodes/Demo/REST/params', (route) => route.fulfill({ json: { notes: 'Long notes', settings: { ready: true } } }));
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-nav-page-id="Config"]').click();
    await page.locator('nodel-collapse[label="Parameters"] summary').click();
    const dark = testInfo.project.name === 'chromium-dark-desktop';
    const params = page.locator('nodel-params');
    for (const [label, minHeight] of [[/^Notes$/, '96px'], [/^Settings\b/, '128px']] as const) {
      const field = params.locator('textarea').and(params.getByRole('textbox', { name: label }));
      await expect(field).toBeVisible();
      await expect(field).toHaveCSS('min-height', minHeight);
      await expect(field).toHaveCSS('background-color', dark ? 'rgb(48, 48, 48)' : 'rgb(255, 255, 255)');
      await expect(field).toHaveCSS('border-top', dark ? '1px solid rgb(163, 163, 163)' : '1px solid rgb(115, 115, 115)');
      await expect(field).toHaveCSS('padding', '8px');
    }
  });

  test('background canvas and public hit areas are usable without overlapping neighbors', async ({ page, hasTouch }, testInfo) => {
    test.skip(testInfo.project.name === 'chromium-forced-colors', 'Forced colours replace the authored body and backdrop colours asserted here.');
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const app = page.locator('nodel-app');
    await app.evaluate((element) => {
      element.setAttribute('theme', 'dark');
      element.setAttribute('background-color', 'theme');
      element.insertAdjacentHTML('beforeend', '<div data-unit-f-toggle-row style="display:flex;align-items:center;gap:0"><nodel-theme-toggle data-unit-f-theme-toggle></nodel-theme-toggle><button class="nodel-button" data-unit-f-theme-neighbor>Adjacent action</button></div>');
      element.insertAdjacentHTML('beforeend', '<nodel-select data-unit-f-select><nodel-button value="unit-f-option">Unit F option</nodel-button><nodel-button value="unit-f-option-2">Adjacent option</nodel-button></nodel-select>');
    });
    await expect.poll(() => app.evaluate((element) => getComputedStyle(element, '::before').backgroundColor)).toBe('rgb(23, 23, 23)');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(9, 9, 9)');
    const recipe = page.locator('nodel-collapse[label="Recipe"] details');
    await recipe.locator('summary').click();
    const codeMirror = page.locator('nodel-editor .cm-editor');
    await expect(codeMirror).toBeVisible();
    const logWell = page.locator('nodel-log .nodel-log-panel');
    await expect(logWell).toBeVisible();
    const insetSurfacesBefore = await page.evaluate(() => ({
      editorBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-editor .cm-editor')!).backgroundColor,
      editorForeground: getComputedStyle(document.querySelector<HTMLElement>('nodel-editor .cm-content')!).color,
      logWellBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-panel')!).backgroundColor,
      logRowBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-row')!).backgroundColor,
      logRowColor: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-row')!).color
    }));
    await page.evaluate(() => document.documentElement.style.setProperty('--nodel-body-background', 'rgb(12, 34, 56)'));
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(12, 34, 56)');
    await expect.poll(() => app.evaluate((element) => getComputedStyle(element, '::before').backgroundColor)).toBe('rgb(23, 23, 23)');
    const insetSurfacesAfter = await page.evaluate(() => ({
      editorBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-editor .cm-editor')!).backgroundColor,
      editorForeground: getComputedStyle(document.querySelector<HTMLElement>('nodel-editor .cm-content')!).color,
      logWellBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-panel')!).backgroundColor,
      logRowBackground: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-row')!).backgroundColor,
      logRowColor: getComputedStyle(document.querySelector<HTMLElement>('nodel-log .nodel-log-row')!).color
    }));
    expect(insetSurfacesAfter).toEqual(insetSurfacesBefore);
    await page.evaluate(() => document.documentElement.style.removeProperty('--nodel-body-background'));
    await app.evaluate((element) => element.setAttribute('background-color', '#123456'));
    await expect.poll(() => app.evaluate((element) => getComputedStyle(element, '::before').backgroundColor)).toBe('rgb(18, 52, 86)');
    await app.evaluate((element) => element.setAttribute('background-color', 'theme'));
    const description = page.locator('nodel-description .nodel-description-toggle');
    const toastHost = app.locator('nodel-toast-host');
    await toastHost.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ id: 'unit-f-hit', message: 'Hit target check', persistent: true }));
    const close = toastHost.locator('.nodel-toast-close');
    const toggle = page.locator('[data-unit-f-theme-toggle] .nodel-theme-switch');
    await expect(description).toBeVisible();
    await expect(close).toBeVisible();
    await expect(toggle).toBeVisible();
    await page.locator('[data-unit-f-theme-neighbor]').evaluate((element) => element.addEventListener('click', () => {
      (window as Window & { __unitFThemeNeighborClicked?: number }).__unitFThemeNeighborClicked = ((window as Window & { __unitFThemeNeighborClicked?: number }).__unitFThemeNeighborClicked ?? 0) + 1;
    }));
    const adjacentTarget = await page.evaluate(() => {
      const toggleRect = document.querySelector<HTMLElement>('[data-unit-f-theme-toggle] .nodel-theme-switch')!.getBoundingClientRect();
      const neighborRect = document.querySelector<HTMLElement>('[data-unit-f-theme-neighbor]')!.getBoundingClientRect();
      return { x: neighborRect.x + 2, y: toggleRect.y + toggleRect.height / 2, neighborX: neighborRect.x, toggleRight: toggleRect.right };
    });
    expect(adjacentTarget.neighborX).toBe(adjacentTarget.toggleRight);
    const adjacentAction = page.locator('[data-unit-f-theme-neighbor]');
    await adjacentAction.click({ position: { x: 2, y: (await adjacentAction.boundingBox())!.height / 2 } });
    await expect.poll(() => page.evaluate(() => (window as Window & { __unitFThemeNeighborClicked?: number }).__unitFThemeNeighborClicked)).toBe(1);
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const select = page.locator('[data-unit-f-select]');
    const trigger = select.locator('.nodel-select-trigger');
    await trigger.click();
    const option = select.locator('.nodel-select-panel .nodel-button-touch').filter({ hasText: 'Unit F option' });
    await expect(option).toBeVisible();
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
      };
      const descriptionButton = document.querySelector<HTMLElement>('.nodel-description-toggle')!;
      const descriptionRect = descriptionButton.getBoundingClientRect();
      const pseudo = getComputedStyle(descriptionButton, '::before');
      return {
        close: box('.nodel-toast-close'),
        closeIcon: box('.nodel-toast-close svg'),
        toastMessage: box('.nodel-toast-message'),
        toggle: box('[data-unit-f-theme-toggle] .nodel-theme-switch'),
        thumb: box('[data-unit-f-theme-toggle] .nodel-theme-switch-thumb'),
        themeNeighbor: box('[data-unit-f-theme-neighbor]'),
        trackStyle: (() => {
          const track = document.querySelector<HTMLElement>('[data-unit-f-theme-toggle] .nodel-theme-switch')!;
          const style = getComputedStyle(track, '::before');
          return { width: style.width, height: style.height, radius: style.borderTopLeftRadius, pointerEvents: style.pointerEvents };
        })(),
        description: { x: descriptionRect.x, y: descriptionRect.y, width: descriptionRect.width, height: descriptionRect.height, pseudoContent: pseudo.content },
        option: box('.nodel-select-panel .nodel-button-touch'),
        nextOption: (() => {
          const rect = document.querySelectorAll<HTMLElement>('.nodel-select-panel .nodel-button-touch')[1]!.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
        })()
      };
    });
    expect(boxes.close.width).toBeGreaterThanOrEqual(44);
    expect(boxes.close.height).toBeGreaterThanOrEqual(44);
    expect(boxes.closeIcon).toMatchObject({ width: 16, height: 16 });
    await expect(close.locator('svg')).toHaveClass(/\bh-4 w-4\b/);
    expect(boxes.close.x >= boxes.toastMessage.right || boxes.toastMessage.x >= boxes.close.right || boxes.close.y >= boxes.toastMessage.bottom || boxes.toastMessage.y >= boxes.close.bottom).toBe(true);
    expect(boxes.toggle.height).toBeGreaterThanOrEqual(44);
    expect(boxes.toggle.width).toBeGreaterThanOrEqual(44);
    expect(boxes.thumb.height).toBe(24);
    expect(boxes.thumb.x).toBeGreaterThanOrEqual(boxes.toggle.x);
    expect(boxes.thumb.right).toBeLessThanOrEqual(boxes.toggle.right);
    expect(boxes.toggle.x >= boxes.themeNeighbor.right || boxes.themeNeighbor.x >= boxes.toggle.right || boxes.toggle.y >= boxes.themeNeighbor.bottom || boxes.themeNeighbor.y >= boxes.toggle.bottom).toBe(true);
    expect(boxes.themeNeighbor.x).toBe(boxes.toggle.right);
    expect(boxes.trackStyle).toEqual({ width: '64px', height: '32px', radius: '9999px', pointerEvents: 'none' });
    expect(boxes.description.pseudoContent).not.toBe('none');
    expect(boxes.option.height).toBeGreaterThanOrEqual(44);
    expect(boxes.option.y >= boxes.nextOption.bottom || boxes.nextOption.y >= boxes.option.bottom).toBe(true);
    await option.click();
    await expect(trigger).toContainText('Unit F option');
    await toggle.scrollIntoViewIfNeeded();
    // Use real pointer clicks inside every corner. Touch checks the centered
    // 44px square, avoiding the browser's touch retargeting across a shared edge.
    for (const [i, corner] of ['top-left', 'bottom-right', 'top-right', 'bottom-left'].entries()) {
      const point = await toggle.evaluate((button, { corner, hasTouch }) => {
        const rect = button.getBoundingClientRect();
        const insetX = hasTouch ? (rect.width - 44) / 2 + 1 : 1;
        const x = corner.endsWith('left') ? rect.left + insetX : rect.right - insetX;
        const y = corner.startsWith('top') ? rect.top + 1 : rect.bottom - 1;
        return { x, y, hitsButton: button.contains(document.elementFromPoint(x, y)) };
      }, { corner, hasTouch });
      expect(point.hitsButton, corner).toBe(true);
      if (hasTouch) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      await expect(toggle).toHaveAttribute('aria-checked', i % 2 === 0 ? 'false' : 'true');
    }
    expect(await page.evaluate(() => (window as Window & { __unitFThemeNeighborClicked?: number }).__unitFThemeNeighborClicked)).toBe(1);
    await toggle.click();
    await expect.poll(() => page.locator('html').getAttribute('data-theme')).toBe('light');
    await description.evaluate((button) => button.scrollIntoView({ block: 'center' }));
    const descriptionBounds = await description.boundingBox();
    expect(descriptionBounds).not.toBeNull();
    await page.mouse.click(descriptionBounds!.x + descriptionBounds!.width / 2, descriptionBounds!.y - 4);
    await expect(description).toHaveAttribute('aria-expanded', 'true');

    const descriptionHost = page.locator('nodel-description');
    const markdownLink = descriptionHost.locator('[data-unit-f-markdown-link]');
    await descriptionHost.evaluate((element) => {
      element.style.width = '18rem';
      element.setAttribute('open', '');
      const content = element.querySelector<HTMLElement>('.nodel-description-content')!;
      content.innerHTML = `<p>${'Description words occupy several wrapped lines. '.repeat(3)}</p><p><a data-unit-f-markdown-link href="#unit-f-link">${'A wrapped Markdown link with a long clickable label '.repeat(3)}</a></p>`;
      element.querySelector<HTMLElement>('[data-unit-f-markdown-link]')!.addEventListener('click', (event) => {
        event.preventDefault();
        (window as Window & { __unitFDescriptionLinkClicked?: number }).__unitFDescriptionLinkClicked = ((window as Window & { __unitFDescriptionLinkClicked?: number }).__unitFDescriptionLinkClicked ?? 0) + 1;
      });
    });
    await expect(markdownLink).toBeVisible();
    const overlap = await page.evaluate(() => {
      const linkRects = [...document.querySelector<HTMLElement>('[data-unit-f-markdown-link]')!.getClientRects()];
      const toggle = document.querySelector<HTMLElement>('.nodel-description-toggle')!.getBoundingClientRect();
      const target = { left: toggle.left + toggle.width / 2 - 22, right: toggle.left + toggle.width / 2 + 22, top: toggle.top + toggle.height / 2 - 22, bottom: toggle.top + toggle.height / 2 + 22 };
      return linkRects.some((rect) => rect.left < target.right && target.left < rect.right && rect.top < target.bottom && target.top < rect.bottom);
    });
    expect(overlap).toBe(false);
    await markdownLink.click();
    await expect.poll(() => page.evaluate(() => (window as Window & { __unitFDescriptionLinkClicked?: number }).__unitFDescriptionLinkClicked)).toBe(1);
    await close.click();
    await expect(toastHost.locator('.nodel-toast')).toHaveCount(0);

    await app.evaluate((element) => element.insertAdjacentHTML('beforeend', '<nodel-group data-unit-f-fader label="Fader frame"><nodel-fader value="50"></nodel-fader></nodel-group>'));
    const fader = page.locator('[data-unit-f-fader] .nodel-fader-shell');
    await expect(fader).toBeVisible();
    const groupShell = page.locator('[data-unit-f-fader] .nodel-group-shell');
    await expect.poll(() => fader.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
    await expect.poll(() => groupShell.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe('rgb(212, 212, 212)');
  });
});

test.describe('Unit E core-page sticky toolbar and focus visibility', () => {
  async function addDeepRouteContent(page: Page) {
    // Measure after the mocked description and activity records render, so
    // layout/scroll anchoring during hydration can't change the starting y.
    await expect(page.getByRole('button', { name: 'Show more' })).toBeVisible();
    await expect(page.locator('nodel-log').getByText('Start', { exact: true })).toBeVisible();
    await page.locator('nodel-page[title="Activity"]').evaluate((activity) => {
      const deepContent = document.createElement('div');
      deepContent.dataset.deepRouteScrollFixture = '';
      deepContent.style.blockSize = '5000px';
      deepContent.style.minBlockSize = '5000px';
      deepContent.style.flex = '0 0 5000px';
      activity.appendChild(deepContent);
    });
    return page.locator('[data-deep-route-scroll-fixture]');
  }

  async function stableRouteGeometry(content: Locator) {
    return content.evaluate(async (element) => {
      const measure = () => ({ top: element.getBoundingClientRect().top, scrollY: window.scrollY });
      const samples = [measure()];
      // Observe settled geometry without allowing a one-frame jump to pass.
      for (let frame = 0; frame < 3; frame += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        samples.push(measure());
      }
      return samples;
    });
  }

  test('keeps focused binding controls below the measured toolbar and navigation usable at mobile breakpoints', async ({ page }) => {
    await installKeyboardNode(page);
    for (const viewport of [{ width: 360, height: 800 }, { width: 800, height: 360 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
      const toolbar = page.locator('nodel-toolbar[data-nodel-sticky-toolbar]');
      await expect(toolbar).toBeVisible();
      await expect.poll(() => toolbar.evaluate((element) => getComputedStyle(element).position)).toBe('sticky');
      await expect.poll(() => page.locator('html').evaluate((element) => getComputedStyle(element).scrollPaddingTop)).not.toBe('0px');

      await page.locator('[data-nav-page-id="Config"]').click();
      await expect(page.locator('nodel-page[title="Config"]')).toHaveAttribute('data-active-page', 'true');
      const bindings = page.locator('nodel-bindings');
      const row = bindings.locator('[data-bindings-row-id]').first();
      await expect(row).toBeVisible();
      await row.evaluate((element) => { element.id = 'deep-binding-target'; });
      await page.evaluate(() => { window.location.hash = 'deep-binding-target'; });
      await expect.poll(async () => {
        const rowTop = await row.evaluate((element) => element.getBoundingClientRect().top);
        const toolbarBottom = await toolbar.evaluate((element) => element.getBoundingClientRect().bottom);
        return rowTop - toolbarBottom;
      }, { message: `anchor navigation at ${viewport.width}x${viewport.height} must clear toolbar` }).toBeGreaterThanOrEqual(-1);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(() => toolbar.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBe(0);

      const focusables = bindings.locator('input:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])');
      const count = await focusables.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        const target = focusables.nth(index);
        if (!(await target.isVisible())) continue;
        await target.focus();
        await expect.poll(async () => {
          const targetTop = await target.evaluate((element) => element.getBoundingClientRect().top);
          const toolbarBottom = await toolbar.evaluate((element) => element.getBoundingClientRect().bottom);
          return targetTop - toolbarBottom;
        }, { message: `focused binding control ${index} at ${viewport.width}x${viewport.height} must not be behind toolbar` }).toBeGreaterThanOrEqual(-1);
      }

      const lastFocusable = focusables.nth(count - 1);
      await lastFocusable.focus();
      for (let step = 0; step < count; step += 1) {
        await page.keyboard.press('Shift+Tab');
        const activeInBindings = await bindings.evaluate((element) => element.contains(document.activeElement));
        if (!activeInBindings) break;
        await expect.poll(async () => {
          const active = page.locator(':focus');
          const activeTop = await active.evaluate((element) => element.getBoundingClientRect().top);
          const toolbarBottom = await toolbar.evaluate((element) => element.getBoundingClientRect().bottom);
          return activeTop - toolbarBottom;
        }, { message: `Shift+Tab focus at ${viewport.width}x${viewport.height} must not be behind toolbar` }).toBeGreaterThanOrEqual(-1);
      }

      const activity = page.locator('[data-nav-page-id="Activity"]');
      const activityBounds = await activity.boundingBox();
      expect(activityBounds).not.toBeNull();
      expect(activityBounds!.y).toBeGreaterThanOrEqual(0);
      expect(activityBounds!.y + activityBounds!.height).toBeLessThanOrEqual(viewport.height);
      await activity.click();
      await expect(page.locator('nodel-page[title="Activity"]')).toHaveAttribute('data-active-page', 'true');
    }
  });

  test('keeps 320px content within the viewport and authored/node-list toolbars static', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-toolbar[data-nodel-sticky-toolbar]')).toHaveCSS('position', 'sticky');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('nodel-toolbar[data-nodel-sticky-toolbar]')).toHaveCSS('position', 'static');

    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/nodes.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-toolbar')).toHaveCSS('position', 'static');
    await expect(page.locator('nodel-toolbar')).not.toHaveAttribute('data-nodel-sticky-toolbar', '');

    await page.goto('/components.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-toolbar')).toHaveCSS('position', 'static');
  });

  test('measures and releases owner-scoped scroll padding across media changes and disconnect', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const toolbar = page.locator('nodel-toolbar[data-nodel-sticky-toolbar]');
    const root = page.locator('html');
    const initialPadding = await root.evaluate((element) => element.style.getPropertyValue('--nodel-sticky-toolbar-height'));
    expect(initialPadding).toContain('calc(');

    await page.setViewportSize({ width: 800, height: 360 });
    await expect(toolbar).toHaveCSS('position', 'sticky');
    await page.setViewportSize({ width: 800, height: 600 });
    await expect(toolbar).toHaveCSS('position', 'static');
    await expect.poll(() => root.evaluate((element) => element.style.getPropertyValue('--nodel-sticky-toolbar-height'))).toBe('');

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(toolbar).toHaveCSS('position', 'sticky');
    await expect.poll(() => root.evaluate((element) => element.style.getPropertyValue('--nodel-sticky-toolbar-height'))).toContain('calc(');
    await root.evaluate((element) => element.style.setProperty('--nodel-sticky-toolbar-height', '13px'));
    await toolbar.evaluate((element) => element.remove());
    await expect.poll(() => root.evaluate((element) => element.style.getPropertyValue('--nodel-sticky-toolbar-height'))).toBe('13px');
    await root.evaluate((element) => (element as HTMLElement).style.removeProperty('--nodel-sticky-toolbar-height'));
  });

  test('reserves a nonzero safe area once and remeasures border-box height for deep fragment anchors', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const root = page.locator('html');
    const toolbar = page.locator('nodel-toolbar[data-nodel-sticky-toolbar]');
    const activityHeading = page.locator('nodel-page[title="Activity"] nodel-title[level="1"]');
    await expect(activityHeading).toBeVisible();
    await toolbar.evaluate((element) => {
      const host = element as HTMLElement;
      host.style.boxSizing = 'content-box';
      host.style.blockSize = '108px';
      host.style.paddingBlock = '0px';
    });
    await root.evaluate((element) => element.style.setProperty('--nodel-sticky-safe-area-top', '44px'));
    const initialGeometry = await page.evaluate(() => {
      const toolbar = document.querySelector('nodel-toolbar[data-nodel-sticky-toolbar]')!;
      const heading = document.querySelector('nodel-page[title="Activity"] nodel-title[level="1"]')!;
      const toolbarRect = toolbar.getBoundingClientRect();
      const headingRect = heading.getBoundingClientRect();
      const hit = document.elementFromPoint(headingRect.left + 1, headingRect.top + 1);
      return {
        toolbarTop: toolbarRect.top,
        toolbarBottom: toolbarRect.bottom,
        toolbarHeight: toolbarRect.height,
        headingTop: headingRect.top,
        headingHit: hit === heading || heading.contains(hit)
      };
    });
    expect(initialGeometry.toolbarTop).toBe(44);
    expect(initialGeometry.toolbarHeight).toBe(109);
    expect(initialGeometry.headingTop).toBeGreaterThanOrEqual(initialGeometry.toolbarBottom);
    expect(initialGeometry.headingHit).toBe(true);
    await expect.poll(() => root.evaluate((element) => getComputedStyle(element).scrollPaddingTop)).toBe('153px');

    await page.locator('[data-nav-page-id="Config"]').click();
    const row = page.locator('nodel-bindings [data-bindings-row-id]').first();
    await row.evaluate((element) => { element.id = 'resized-deep-anchor'; });
    await page.evaluate(() => { window.location.hash = 'resized-deep-anchor'; });
    await expect.poll(async () => {
      const [top, toolbarBottom] = await Promise.all([
        row.evaluate((element) => element.getBoundingClientRect().top),
        toolbar.evaluate((element) => element.getBoundingClientRect().bottom)
      ]);
      return top - toolbarBottom;
    }).toBeGreaterThanOrEqual(-1);

    const beforeHeight = await toolbar.evaluate((element) => element.getBoundingClientRect().height);
    expect(beforeHeight).toBe(109);
    await toolbar.evaluate((element) => { (element as HTMLElement).style.paddingBlockStart = '60px'; });
    await expect.poll(() => toolbar.evaluate((element) => element.getBoundingClientRect().height)).toBe(169);
    await expect.poll(() => root.evaluate((element) => getComputedStyle(element).scrollPaddingTop)).toBe('213px');
    await row.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    const clearedAnchor = await page.evaluate(() => {
      const toolbar = document.querySelector('nodel-toolbar[data-nodel-sticky-toolbar]')!;
      const anchor = document.getElementById('resized-deep-anchor')!;
      const toolbarRect = toolbar.getBoundingClientRect();
      const anchorRect = anchor.getBoundingClientRect();
      const hit = document.elementFromPoint(anchorRect.left + 1, anchorRect.top + 1);
      return { anchorTop: anchorRect.top, toolbarBottom: toolbarRect.bottom, hitIsToolbar: Boolean(hit && toolbar.contains(hit)) };
    });
    expect(clearedAnchor.anchorTop).toBeGreaterThanOrEqual(clearedAnchor.toolbarBottom - 1);
    expect(clearedAnchor.hitIsToolbar).toBe(false);
  });

  test('does not change deep route scroll when the drawer or fixed toast receives focus', async ({ page }, testInfo) => {
    await installDemoNode(page);
    for (const viewport of [{ width: 360, height: 800 }, { width: 320, height: 800 }, { width: 800, height: 360 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
      await addDeepRouteContent(page);
      await page.evaluate(() => { document.scrollingElement!.scrollTop = 2200; });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const scrollBefore = await page.evaluate(() => window.scrollY);
      expect(scrollBefore).toBeGreaterThan(2000);
      const deepRoutePositionBefore = await page.locator('[data-deep-route-scroll-fixture]').evaluate((element) => element.getBoundingClientRect().top);

      const toolbar = page.locator('nodel-toolbar[data-nodel-sticky-toolbar]');
      const openMenu = page.getByRole('button', { name: 'Open node menu' });
      await expect.poll(() => toolbar.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBe(0);
      const triggerBounds = await openMenu.boundingBox();
      expect(triggerBounds).not.toBeNull();
      const triggerHit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-node-menu-open]') !== null, {
        x: triggerBounds!.x + triggerBounds!.width / 2,
        y: triggerBounds!.y + triggerBounds!.height / 2
      });
      expect(triggerHit).toBe(true);
      const x = triggerBounds!.x + triggerBounds!.width / 2;
      const y = triggerBounds!.y + triggerBounds!.height / 2;
      if (testInfo.project.use.hasTouch) {
        await page.touchscreen.tap(x, y);
      } else {
        await page.mouse.click(x, y);
      }
      await expect(page.locator('.nodel-node-menu-drawer')).toBeVisible();
      await expect.poll(() => page.locator('[data-deep-route-scroll-fixture]').evaluate((element) => element.getBoundingClientRect().top)).toBe(deepRoutePositionBefore);
      await page.locator('.nodel-node-menu-drawer').getByRole('button', { name: 'Close node menu' }).click();
      await expect(page.locator('.nodel-node-menu-drawer')).toBeHidden();
      await expect.poll(() => page.locator('[data-deep-route-scroll-fixture]').evaluate((element) => element.getBoundingClientRect().top)).toBe(deepRoutePositionBefore);

      const toastHost = page.locator('nodel-toast-host').first();
      await toastHost.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ id: 'no-scroll-focus', message: 'Fixed toast', persistent: true }));
      const closeToast = toastHost.locator('[data-toast-dismiss="no-scroll-focus"]');
      const scrollBeforeToastFocus = await page.evaluate(() => window.scrollY);
      await closeToast.evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
      await expect(closeToast).toBeFocused();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBeforeToastFocus);
      const toastCoordinates = await closeToast.boundingBox();
      expect(toastCoordinates).not.toBeNull();
      const fixedToastHit = await page.evaluate(({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return Boolean(hit?.closest('nodel-toast-host'));
      }, { x: toastCoordinates!.x + toastCoordinates!.width / 2, y: toastCoordinates!.y + toastCoordinates!.height / 2 });
      expect(fixedToastHit).toBe(true);
      await page.locator('nodel-toast-host').evaluate((element) => (element as HTMLElement & { dismiss: (id: string) => void }).dismiss('no-scroll-focus'));
      expect(await toolbar.evaluate((element) => getComputedStyle(element).position)).toBe('sticky');
    }
  });

  test('reveals keyboard focus in the short drawer without scrolling the deep route', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 360 });
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const routeContent = await addDeepRouteContent(page);
    const trigger = page.getByRole('button', { name: 'Open node menu' });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await page.evaluate(() => { document.scrollingElement!.scrollTop = 1400; });
    const [before] = await stableRouteGeometry(routeContent);
    expect(before!.scrollY).toBe(1400);

    const drawer = page.getByRole('dialog', { name: 'Node menu' });
    const close = drawer.getByRole('button', { name: 'Close node menu' });
    const diagnostics = drawer.getByRole('link', { name: 'Diagnostics' });
    const themeSwitch = drawer.getByRole('switch');
    const scroller = drawer.locator('.nodel-node-menu-content');
    await page.keyboard.press('Enter');
    await expect(close).toBeFocused();
    const closeAtOpen = await close.boundingBox();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
    expect(await diagnostics.evaluate((element) => element.getBoundingClientRect().top)).toBeGreaterThan(360);

    async function expectLockedRoute() {
      for (const sample of await stableRouteGeometry(routeContent)) {
        expect(sample).toEqual({ top: before!.top, scrollY: 0 });
      }
    }

    async function expectVisibleFocus(target: Locator) {
      await expect(target).toBeFocused();
      expect(await target.evaluate((element) => {
        const clip = element.closest('.nodel-node-menu-content') ?? element.closest('.nodel-node-menu-drawer')!;
        const bounds = element.getBoundingClientRect();
        const clipBounds = clip.getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        return bounds.top >= Math.max(0, clipBounds.top) - 1
          && bounds.bottom <= Math.min(window.innerHeight, clipBounds.bottom) + 1
          && element.contains(hit);
      })).toBe(true);
      await expectLockedRoute();
    }

    await expectVisibleFocus(close);
    for (const [key, target] of [
      ['Shift+Tab', diagnostics], ['Tab', close],
      ['End', diagnostics], ['Home', close],
      ['ArrowUp', diagnostics], ['ArrowDown', close],
      ['ArrowDown', drawer.getByRole('textbox', { name: 'Rename' })],
      ['End', diagnostics],
      ['ArrowUp', drawer.getByRole('link', { name: 'Components' })],
      ['ArrowUp', drawer.getByRole('link', { name: 'Toolkit' })],
      ['ArrowUp', themeSwitch]
    ] as const) {
      await test.step(key, async () => {
        await page.keyboard.press(key);
        await expectVisibleFocus(target);
        if (target === diagnostics) expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      });
    }

    const switchBounds = await themeSwitch.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const misses: string[] = [];
      for (const x of [0.1, 0.5, 0.75, 0.9]) {
        for (const y of [0.15, 0.3, 0.5, 0.85]) {
          const hit = document.elementFromPoint(bounds.x + x * bounds.width, bounds.y + y * bounds.height);
          if (!element.contains(hit)) misses.push(`${x},${y}: ${hit?.closest('button')?.ariaLabel ?? hit?.tagName ?? 'no hit'}`);
        }
      }
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, misses };
    });
    expect(switchBounds.misses).toEqual([]);
    expect(await close.boundingBox()).toEqual(closeAtOpen);
    expect(switchBounds.y).toBeGreaterThanOrEqual(closeAtOpen!.y + closeAtOpen!.height);

    const checkedBefore = await themeSwitch.getAttribute('aria-checked');
    const themeBefore = await page.locator('html').getAttribute('data-theme');
    await page.mouse.click(switchBounds.x + switchBounds.width * 0.75, switchBounds.y + switchBounds.height * 0.3);
    await expect(themeSwitch).toHaveAttribute('aria-checked', checkedBefore === 'true' ? 'false' : 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', themeBefore === 'dark' ? 'light' : 'dark');
    await expect(drawer).toBeVisible();
    await expectLockedRoute();

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
    for (const sample of await stableRouteGeometry(routeContent)) expect(sample).toEqual(before);
  });

  test('uses the live scroll position for keyboard open after an abandoned pointer press', async ({ page, browserName }, testInfo) => {
    await page.setViewportSize({ width: 800, height: 360 });
    await installDemoNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const routeContent = await addDeepRouteContent(page);
    const trigger = page.getByRole('button', { name: 'Open node menu' });
    const drawer = page.getByRole('dialog', { name: 'Node menu' });
    await expect(trigger).toBeVisible();
    const cases = [{ key: 'Enter', cancelTouch: false }, { key: 'Space', cancelTouch: false }];
    if (browserName === 'chromium' && testInfo.project.use.hasTouch) cases.push({ key: 'Enter', cancelTouch: true });
    for (const { key, cancelTouch } of cases) {
      if (cancelTouch) await trigger.evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
      await page.evaluate(() => { document.scrollingElement!.scrollTop = 1000; });
      const [start] = await stableRouteGeometry(routeContent);
      expect(start!.scrollY).toBe(1000);
      const bounds = await trigger.boundingBox();
      expect(bounds).not.toBeNull();
      const point = { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 };
      if (cancelTouch) {
        // Playwright can tap in either engine; Chromium's input protocol also
        // allows cancellation of an actual touch without dispatching DOM events.
        await trigger.evaluate((element) => {
          element.addEventListener('pointercancel', (event) => {
            if (event.isTrusted) element.setAttribute('data-test-touch-cancelled', '');
          }, { once: true });
        });
        const session = await page.context().newCDPSession(page);
        try {
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        } finally {
          await session.detach();
        }
        await expect(trigger).toHaveAttribute('data-test-touch-cancelled', '');
      } else {
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await expect(trigger).toBeFocused();
        await page.mouse.move(100, 280, { steps: 5 });
        await page.mouse.up();
      }
      await expect(drawer).toBeHidden();
      for (const sample of await stableRouteGeometry(routeContent)) expect(sample).toEqual(start);

      await page.evaluate(() => { document.scrollingElement!.scrollTop = 1400; });
      const [before] = await stableRouteGeometry(routeContent);
      expect(before!.scrollY).toBe(1400);
      await expect(trigger).toBeFocused();
      await page.keyboard.press(key);
      await expect(drawer.getByRole('button', { name: 'Close node menu' })).toBeFocused();
      for (const sample of await stableRouteGeometry(routeContent)) expect(sample).toEqual({ top: before!.top, scrollY: 0 });
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(trigger).toBeFocused();
      for (const sample of await stableRouteGeometry(routeContent)) expect(sample).toEqual(before);
    }
  });

  test('preserves overlay layering while the core toolbar is sticky', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await installKeyboardNode(page);
    await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
    const toolbar = page.locator('nodel-toolbar[data-nodel-sticky-toolbar]');
    expect(await toolbar.evaluate((element) => getComputedStyle(element).zIndex)).toBe('30');
    const menu = page.locator('.nodel-toolbar-group-menu');
    if (await menu.count()) {
      expect(await menu.evaluate((element) => getComputedStyle(element).zIndex)).toBe('20');
    }

    await page.getByRole('button', { name: 'Open node menu' }).click();
    const drawerLayer = page.locator('.nodel-node-menu-layer');
    const drawer = page.locator('.nodel-node-menu-drawer');
    await expect(drawer).toBeVisible();
    expect(await drawerLayer.evaluate((element) => getComputedStyle(element).zIndex)).toBe('40');
    await drawer.getByRole('button', { name: 'Close node menu' }).click();
    await expect(drawer).toBeHidden();

    await page.locator('[data-nav-page-id="Config"]').click();
    await page.route('**/REST/nodeURLs', (route) => route.fulfill({ json: [{ node: 'Demo', address: 'http://127.0.0.1:4173/nodes/Demo/', host: '127.0.0.1' }] }));
    const nodeInput = page.locator('nodel-bindings [data-bindings-node]').first();
    await nodeInput.fill('De');
    const bindingPopover = page.locator('nodel-bindings .nodel-bindings-popover').filter({ has: page.locator('[data-bindings-option="node"]') }).first();
    await expect(bindingPopover).toBeVisible();
    expect(await bindingPopover.evaluate((element) => getComputedStyle(element).zIndex)).toBe('20');
    expect(await toolbar.evaluate((element) => getComputedStyle(element).zIndex)).toBe('30');

    const toastHost = page.locator('nodel-toast-host').first();
    await toastHost.evaluate((element) => (element as HTMLElement & { show: (detail: object) => string }).show({ id: 'sticky-layer', message: 'Above sticky toolbar', persistent: true }));
    await expect(toastHost.locator('.nodel-toast')).toBeVisible();
    expect(Number(await toastHost.evaluate((element) => getComputedStyle(element).zIndex))).toBeGreaterThan(30);
  });
});

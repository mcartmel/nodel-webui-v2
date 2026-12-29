import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const animationReset = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    caret-color: transparent !important;
  }
`;

async function openCatalogue(page: Page, pageId: string) {
  await page.goto(`/components.html#${pageId}`, { waitUntil: 'domcontentloaded' });
  await page.locator(`nodel-page[data-page-id="${pageId}"][active]`).waitFor();
  await page.evaluate(async () => {
    await document.fonts?.ready;
  });
  await expect.poll(async () => page.locator('pre.nodel-catalogue-code').evaluateAll((pres) =>
    pres.every((pre) => pre.closest('[data-catalogue-example]') || pre.parentElement?.hasAttribute('data-catalogue-copy-container'))
  )).toBe(true);
  await page.addStyleTag({ content: animationReset });
}

async function resetScreenshotState(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
}

async function captureWithCompositingNormalization(
  page: Page,
  target: Locator,
  selector: string,
  screenshot: string,
  options: ReturnType<typeof catalogueScreenshotOptions>
) {
  // Stabilize text rasterization with a temporary GPU layer for these element captures only.
  // This helper is never used for full-page or fixed-overlay shots; the style is removed in finally.
  const style = await page.addStyleTag({ content: `${selector} { transform: translateZ(0); }` });
  try {
    await expect(target).toHaveScreenshot(screenshot, options);
  } finally {
    await style.evaluate((element) => {
      if (element.parentNode) element.parentNode.removeChild(element);
    });
  }
}

function catalogueScreenshotOptions(testInfo: TestInfo) {
  return {
    maxDiffPixels: testInfo.project.name === 'firefox-light-desktop' ? 2000 : 150
  };
}

async function captureCatalogueExample(page: Page, testInfo: TestInfo, pageId: string, exampleId: string, screenshot: string) {
  await openCatalogue(page, pageId);
  const example = page.locator(`[data-catalogue-example="${exampleId}"]`);
  await expect(example).toBeVisible();
  const options = catalogueScreenshotOptions(testInfo);
  if (exampleId === 'toggles-switch-states' || exampleId === 'media-qr-codes') {
    await captureWithCompositingNormalization(page, example, 'nodel-app', screenshot, options);
    return;
  }
  await expect(example).toHaveScreenshot(screenshot, options);
}

function isDesktopThemeProject(testInfo: TestInfo) {
  return testInfo.project.name === 'chromium-light-desktop' || testInfo.project.name === 'chromium-dark-desktop';
}

function isForcedColoursProject(testInfo: TestInfo) {
  return testInfo.project.name === 'chromium-forced-colors';
}

test.describe('catalogue visual regressions', () => {
  test('captures standard and code confirmation dialogs', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Confirmation dialog baselines run once for each desktop colour theme.');

    await openCatalogue(page, 'SegmentedChoices');
    const mode = page.locator('[data-catalogue-example="toggles-segmented-choices"] nodel-group').filter({ hasText: 'Mode' });
    await mode.locator('nodel-button[value="Manual"] button').click();
    const host = page.locator('nodel-confirm-host');
    await expect(host).toBeVisible();
    await expect(host.locator('.nodel-confirm-dialog')).toHaveScreenshot('confirm-standard-dialog.png');
    await host.locator('[data-confirm-action="cancel"]').last().click();

    await openCatalogue(page, 'Toggles');
    const shutdown = page.locator('[data-catalogue-example="toggles-actions-confirm"] nodel-group').filter({ hasText: 'Shutdown' });
    await shutdown.locator('nodel-toggle button').click();
    await expect(host).toBeVisible();
    const hoveredDigit = host.locator('[data-confirm-code-digit="6"]');
    await expect(hoveredDigit).toBeVisible();
    await hoveredDigit.hover();
    await expect(host.locator('.nodel-confirm-dialog')).toHaveScreenshot('confirm-code-dialog.png');
  });

  test('keeps code confirmation reachable in mobile landscape', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'This geometry check is specific to a short touch viewport.');

    await page.setViewportSize({ width: 568, height: 320 });
    await openCatalogue(page, 'Toggles');
    const shutdown = page.locator('[data-catalogue-example="toggles-actions-confirm"] nodel-group').filter({ hasText: 'Shutdown' });
    await shutdown.locator('nodel-toggle button').click();
    const dialog = page.locator('.nodel-confirm-dialog');
    await expect(dialog).toBeVisible();
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(320);

    for (const action of ['cancel', 'confirm']) {
      const button = dialog.locator(`[data-confirm-action="${action}"]`);
      await button.scrollIntoViewIfNeeded();
      const buttonBox = await button.boundingBox();
      expect(buttonBox).not.toBeNull();
      expect(buttonBox!.height).toBeGreaterThanOrEqual(44);
      expect(buttonBox!.y).toBeGreaterThanOrEqual(dialogBox!.y);
      expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height);
    }
  });

  test('captures representative control variants', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced-colours uses assertions instead of pixel baselines.');

    await captureCatalogueExample(page, testInfo, 'Buttons', 'buttons-variants', 'buttons-variants.png');
    await captureCatalogueExample(page, testInfo, 'Toggles', 'toggles-switch-states', 'toggle-states.png');
    await captureCatalogueExample(page, testInfo, 'SegmentedChoices', 'toggles-segmented-choices', 'segmented-choices.png');
    await captureCatalogueExample(page, testInfo, 'Select', 'select-options', 'select-options.png');
    await captureCatalogueExample(page, testInfo, 'Steppers', 'stepper-options', 'stepper-options.png');
    await captureCatalogueExample(page, testInfo, 'Readouts', 'readouts', 'readouts.png');
    await captureCatalogueExample(page, testInfo, 'Faders', 'faders-compound-fader', 'faders-and-meters.png');
    await captureCatalogueExample(page, testInfo, 'QRCodes', 'media-qr-codes', 'qr-codes.png');
    await captureCatalogueExample(page, testInfo, 'StatusBlocks', 'media-status-blocks', 'status-variants.png');
    await captureCatalogueExample(page, testInfo, 'Text', 'content-text-surface', 'content-surfaces.png');
    await captureCatalogueExample(page, testInfo, 'Appearance', 'feedback-states', 'feedback-states.png');
  });

  test('captures mixer and round fader comparison', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced-colours uses assertions instead of pixel baselines.');

    await captureCatalogueExample(page, testInfo, 'Faders', 'faders-visual-comparison', 'faders-visual-comparison.png');
  });

  test('captures paired disclosure and field states for theme review', async ({ page }, testInfo) => {
    test.skip(isForcedColoursProject(testInfo), 'Forced-colours uses assertions instead of review captures.');

    await openCatalogue(page, 'Collapse');
    await page.evaluate(() => {
      const fixture = document.createElement('section');
      fixture.dataset.catalogueExample = 'theme-state-review';
      fixture.className = 'nodel-panel space-y-4 p-4';
      fixture.innerHTML = `
        <h2 class="text-base font-semibold text-nodel-fg">Theme state review</h2>
        <div class="grid gap-3 md:grid-cols-2">
          <details class="nodel-collapse nodel-card" open>
            <summary class="nodel-collapse-summary"><span class="nodel-collapse-label">Open populated section</span><span class="nodel-collapse-preview">Open preview</span></summary>
            <div class="nodel-collapse-content space-y-2 p-3"><p class="text-sm text-nodel-fg">Expanded content remains on the owning surface.</p><input class="nodel-field w-full" value="Enabled value" /></div>
          </details>
          <details class="nodel-collapse nodel-card">
            <summary class="nodel-collapse-summary"><span class="nodel-collapse-label">Closed section</span><span class="nodel-collapse-preview">Closed preview</span></summary>
            <div class="nodel-collapse-content p-3">Hidden content</div>
          </details>
        </div>
        <fieldset class="nodel-card grid gap-3 p-3" aria-label="Field states">
          <label class="text-sm text-nodel-fg">Enabled<input class="nodel-field mt-1 w-full" value="Editable" /></label>
          <label class="text-sm text-nodel-muted">Read only<input class="nodel-field mt-1 w-full" value="Read only" readonly /></label>
          <label class="text-sm text-nodel-muted">Disabled<input class="nodel-field mt-1 w-full" value="Disabled" disabled /></label>
        </fieldset>`;
      document.querySelector('nodel-page[active]')?.append(fixture);
    });
    const fixture = page.locator('[data-catalogue-example="theme-state-review"]');
    await expect(fixture).toBeVisible();
    await expect(fixture.locator('details[open] .nodel-collapse-content')).toContainText('Expanded content');
    await expect(fixture.locator('details:not([open]) .nodel-collapse-preview')).toBeVisible();
    await expect(fixture.getByRole('textbox', { name: 'Enabled' })).toHaveValue('Editable');
    await expect(fixture.locator('input[readonly]')).toHaveValue('Read only');
    await expect(fixture.locator('input:disabled')).toHaveValue('Disabled');
    await resetScreenshotState(page);
    await fixture.scrollIntoViewIfNeeded();
    const screenshot = 'theme-state-review.png';
    const options = catalogueScreenshotOptions(testInfo);
    if (testInfo.project.name.includes('mobile')) {
      await captureWithCompositingNormalization(page, fixture, 'nodel-app', screenshot, options);
    } else {
      await expect(fixture).toHaveScreenshot(screenshot, options);
    }
  });

  test('keeps the mobile toolbar in view and captures its open group menu', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'This geometry check is specific to the narrow viewport.');

    await openCatalogue(page, 'Toggles');
    const toolbar = page.locator('nodel-toolbar');
    await expect(toolbar).toBeVisible();

    const hasHorizontalOverflow = await toolbar.evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(hasHorizontalOverflow).toBe(false);

    await page.locator('[data-nav-group-id="Controls"]').click();
    const menu = page.locator('#nodel-menu-Controls');
    await expect(menu).toBeVisible();

    const menuBox = await menu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(390);

    await resetScreenshotState(page);
    await expect(page).toHaveScreenshot('toolbar-open-group-mobile.png');

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const scrolledMenuBox = await menu.boundingBox();
    expect(scrolledMenuBox).not.toBeNull();
    expect(scrolledMenuBox!.y).toBeGreaterThanOrEqual(0);
  });

  test('keeps narrow navigation scrollable through portrait and landscape', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'This geometry check is specific to narrow viewports.');

    await page.setViewportSize({ width: 320, height: 568 });
    await openCatalogue(page, 'Toggles');
    const nav = page.locator('[data-toolbar-nav-list]');
    const documentOverflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(documentOverflows).toBe(false);

    const navMetrics = await nav.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
      return { clientWidth: element.clientWidth, scrollLeft: element.scrollLeft, scrollWidth: element.scrollWidth };
    });
    expect(navMetrics.scrollWidth).toBeGreaterThan(navMetrics.clientWidth);
    expect(navMetrics.scrollLeft).toBeGreaterThan(0);

    await page.locator('[data-nav-group-id="Controls"]').click();
    await page.setViewportSize({ width: 568, height: 320 });
    const menu = page.locator('#nodel-menu-Controls');
    await expect(menu).toBeVisible();
    const menuBox = await menu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(568);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(320);
  });

  test('keeps QR codes square and responsive on mobile', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'This geometry check is specific to narrow viewports.');

    await openCatalogue(page, 'QRCodes');
    const example = page.locator('[data-catalogue-example="media-qr-codes"]');
    const metrics = await example.locator('nodel-qrcode').first().evaluate((element) => {
      const frame = element.querySelector<HTMLElement>('.nodel-qrcode-frame');
      const svg = element.querySelector<SVGSVGElement>('svg');
      const frameBox = frame?.getBoundingClientRect();
      const svgBox = svg?.getBoundingClientRect();
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        frameWidth: frameBox?.width ?? 0,
        svgWidth: svgBox?.width ?? 0,
        svgHeight: svgBox?.height ?? 0
      };
    });

    expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.frameWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.svgWidth).toBeGreaterThan(0);
    expect(metrics.svgWidth).toBeCloseTo(metrics.svgHeight, 0);
  });

  test('captures the busy button state and public overlays', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Focused state baselines run for the desktop themes.');

    await openCatalogue(page, 'Buttons');
    await page.clock.install();
    const states = page.locator('[data-catalogue-example="buttons-sizes-states"]');
    await states.locator('[data-catalogue-busy] button').click();
    await expect(states.locator('[data-catalogue-busy] button')).toHaveClass(/is-busy/);
    await expect(states).toHaveScreenshot('button-states.png');
    await page.clock.runFor(1000);

    await page.locator('nodel-app').evaluate((app) => {
      app.dispatchEvent(new CustomEvent('nodel-confirm', {
        bubbles: true,
        cancelable: true,
        detail: { title: 'Confirm catalogue action', text: 'This dialog is opened through the public event.', tone: 'warning', resolve: () => {} }
      }));
    });
    const confirm = page.getByRole('dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await resetScreenshotState(page);
    await expect(page).toHaveScreenshot('confirm-dialog.png');
    await confirm.getByRole('button', { name: 'Cancel' }).click();

    await page.locator('nodel-app').evaluate((app) => {
      app.dispatchEvent(new CustomEvent('nodel-toast', {
        bubbles: true,
        detail: { message: 'Catalogue notification', detail: 'Opened through the public event.', tone: 'success', persistent: true }
      }));
    });
    const toast = page.locator('.nodel-toast');
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Dismiss notification' }).focus();
    await expect(toast).toHaveScreenshot('toast.png');
  });

  test('centres readout content and visuals consistently', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Readout geometry runs for the desktop themes.');

    await openCatalogue(page, 'Readouts');
    const readouts = page.locator('[data-catalogue-example="readouts"] nodel-readout');
    await expect(readouts).toHaveCount(3);

    const offsets = await readouts.evaluateAll((elements) => elements.flatMap((element) => {
      const shell = element.querySelector<HTMLElement>('.nodel-readout-shell');
      const visual = element.querySelector<HTMLElement>('.nodel-readout-visual');
      const content = element.querySelector<HTMLElement>('.nodel-readout-content');
      const shellBox = shell?.getBoundingClientRect();
      if (!shellBox) {
        return [];
      }
      const shellCenter = shellBox.left + shellBox.width / 2;
      return [visual, content]
        .filter((node): node is HTMLElement => Boolean(node) && !node!.hidden)
        .map((node) => {
          const box = node.getBoundingClientRect();
          return Math.abs(box.left + box.width / 2 - shellCenter);
        });
    }));

    expect(offsets.length).toBeGreaterThan(0);
    for (const offset of offsets) {
      expect(offset).toBeLessThanOrEqual(1);
    }
  });

  test('renders bounded edge-ring examples without changing page containment', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Edge-ring geometry runs for the desktop themes.');

    await openCatalogue(page, 'Readouts');
    const example = page.locator('[data-catalogue-example="readouts-edge"]');
    const rings = example.locator('nodel-readout');
    await expect(rings).toHaveCount(2);

    const metrics = await rings.evaluateAll((elements) => elements.map((element) => {
      const parent = element.parentElement?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const svg = element.querySelector<SVGSVGElement>('.nodel-readout-edge-visual');
      const content = element.querySelector<HTMLElement>('.nodel-readout-content');
      const contentBox = content?.getBoundingClientRect();
      const track = element.querySelector<SVGPathElement>('.nodel-readout-edge-track');
      const progress = element.querySelector<SVGPathElement>('.nodel-readout-edge-progress');
      return {
        parent: parent && { bottom: parent.bottom, left: parent.left, right: parent.right, top: parent.top },
        box: { bottom: box.bottom, left: box.left, right: box.right, top: box.top, width: box.width, height: box.height },
        svg: svg && { width: svg.getBoundingClientRect().width, height: svg.getBoundingClientRect().height },
        contentCenter: contentBox && { x: contentBox.left + contentBox.width / 2, y: contentBox.top + contentBox.height / 2 },
        hostCenter: { x: box.left + box.width / 2, y: box.top + box.height / 2 },
        valueFontSize: Number.parseFloat(getComputedStyle(element.querySelector('.nodel-readout-value')!).fontSize),
        position: element.dataset.notchPosition,
        depth: element.dataset.notchDepth,
        rotation: element.querySelector('svg > g')?.getAttribute('transform'),
        trackPath: track?.getAttribute('d'),
        progressPath: progress?.getAttribute('d')
      };
    }));

    expect(metrics[0]?.position).toBe('bottom');
    expect(metrics[0]?.depth).toBe('15.4167%');
    expect(metrics[0]?.rotation).toBe('rotate(0 120 120)');
    expect(metrics[1]?.position).toBe('left');
    expect(metrics[1]?.rotation).toBe('rotate(90 120 120)');
    for (const metric of metrics) {
      expect(metric.trackPath).toContain('202.999');
      expect(metric.progressPath).toBe(metric.trackPath);
      expect(metric.svg?.width).toBeCloseTo(metric.svg?.height ?? 0, 1);
      expect(metric.contentCenter?.x).toBeCloseTo(metric.hostCenter.x, 1);
      expect(metric.contentCenter?.y).toBeCloseTo(metric.hostCenter.y, 1);
      expect(metric.valueFontSize).toBeGreaterThanOrEqual(26);
      expect(metric.valueFontSize).toBeLessThanOrEqual(48);
      expect(metric.box.left).toBeGreaterThanOrEqual((metric.parent?.left ?? 0) - 1);
      expect(metric.box.right).toBeLessThanOrEqual((metric.parent?.right ?? 0) + 1);
      expect(metric.box.top).toBeGreaterThanOrEqual((metric.parent?.top ?? 0) - 1);
      expect(metric.box.bottom).toBeLessThanOrEqual((metric.parent?.bottom ?? 0) + 1);
    }
    const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(documentWidth).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  });

  test('renders the readout ring fallback without masks', async ({ page }, testInfo) => {
    test.skip(!isDesktopThemeProject(testInfo), 'Focused fallback baselines run for the desktop themes.');

    await openCatalogue(page, 'Readouts');
    await page.addStyleTag({ content: `
      nodel-readout[data-visual='ring'] .nodel-readout-visual { -webkit-mask: none !important; mask: none !important; }
      nodel-readout[data-visual='ring'] .nodel-readout-visual::after { display: block !important; }
    ` });
    const readouts = page.locator('[data-catalogue-example="readouts"]');
    const ring = readouts.locator('nodel-readout[data-visual="ring"]').first();
    await expect(ring).toBeVisible();
    await expect(ring.locator('.nodel-readout-value')).toBeVisible();
    const fallback = await ring.locator('.nodel-readout-visual').evaluate((element) => {
      const visual = getComputedStyle(element);
      const centre = getComputedStyle(element, '::after');
      return { centreBackground: centre.backgroundColor, centreDisplay: centre.display, height: element.clientHeight, width: element.clientWidth, mask: visual.maskImage, webkitMask: visual.webkitMaskImage };
    });
    const surface = await page.locator('html').evaluate((element) => getComputedStyle(element).getPropertyValue('--nodel-surface').trim());
    expect(fallback.centreDisplay).not.toBe('none');
    expect(fallback.centreBackground.replace(/[\s,]/g, '')).toBe(`rgb(${surface})`.replace(/[\s,]/g, ''));
    expect(fallback.height).toBe(fallback.width);
    expect(fallback.mask).toBe('none');
    expect(fallback.webkitMask).toBe('none');
    await expect(readouts).toHaveScreenshot('readout-mask-fallback.png');
  });
  test('keeps forced-colours controls visible and usable', async ({ page }, testInfo) => {
    test.skip(!isForcedColoursProject(testInfo), 'Forced-colours assertions run in the dedicated project.');

    await openCatalogue(page, 'Buttons');
    const variants = page.locator('[data-catalogue-example="buttons-variants"]');
    await expect(variants.locator('button')).toHaveCount(8);
    await expect(variants.getByRole('button', { name: 'Primary' })).toBeVisible();

    expect(testInfo.project.use.contextOptions?.forcedColors).toBe('active');
    const forcedColoursActive = await page.evaluate(() => matchMedia('(forced-colors: active)').matches);
    expect(forcedColoursActive).toBe(true);

    const border = await variants.getByRole('button', { name: 'Default' }).evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.borderTopColor, width: Number.parseFloat(style.borderTopWidth) };
    });
    expect(border.width).toBeGreaterThan(0);
    expect(border.color).not.toBe('rgba(0, 0, 0, 0)');

    const highlight = await page.evaluate(() => {
      const sample = document.createElement('div');
      sample.style.background = 'Highlight';
      document.body.append(sample);
      const color = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return color;
    });
    const primaryBackground = await variants.getByRole('button', { name: 'Primary' }).evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(primaryBackground).toBe(highlight);

    await openCatalogue(page, 'SegmentedChoices');
    const segmentedActive = page.locator('nodel-page[data-page-id="SegmentedChoices"][active] nodel-segmented nodel-button[active] button').first();
    await expect(segmentedActive).toBeVisible();
    await expect(segmentedActive).toHaveCSS('background-color', highlight);

    await page.locator('[data-nav-group-id="Controls"]').click();
    const activeMenuItem = page.locator('#nodel-menu-Controls .nodel-menu-item-active');
    await expect(activeMenuItem).toBeVisible();
    await expect(activeMenuItem).toHaveCSS('background-color', highlight);

    await openCatalogue(page, 'QRCodes');
    const qr = page.locator('[data-catalogue-example="media-qr-codes"] nodel-qrcode').first();
    await expect(qr.locator('svg')).toBeVisible();
    await expect(qr.locator('svg rect')).toHaveAttribute('fill', 'white');
    await expect(qr.locator('svg path')).toHaveAttribute('fill', 'black');
  });
});

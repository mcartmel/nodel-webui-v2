import { expect, test, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';

async function openCatalogue(page: Page, pageId: string) {
  await page.goto(`/components.html#${pageId}`, { waitUntil: 'domcontentloaded' });
  await page.locator(`nodel-page[data-page-id="${pageId}"][active]`).waitFor();
}

async function mountMixerFaders(page: Page) {
  await page.goto('/nodel.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('nodel-app')).toBeVisible();
  await page.evaluate(() => {
    const fixture = document.createElement('div');
    fixture.dataset.geometryContract = 'mixer-faders';
    fixture.style.cssText = 'position:fixed;left:1rem;right:1rem;top:1rem;display:flex;flex-direction:column;gap:1.5rem;z-index:100';
    fixture.innerHTML = `
      <nodel-fader visual="mixer" label="Vertical" nudge="5" value="50" style="width:8rem;height:20rem">
        <nodel-meter value="25" label="Vertical meter"></nodel-meter>
      </nodel-fader>
      <nodel-fader visual="mixer" orientation="horizontal" label="Horizontal" nudge="5" value="50" style="height:8rem">
        <nodel-meter orientation="horizontal" value="25" label="Horizontal meter"></nodel-meter>
      </nodel-fader>
    `;
    document.body.append(fixture);
  });
  const fixture = page.locator('[data-geometry-contract="mixer-faders"]');
  return [fixture.locator('nodel-fader:not([orientation])'), fixture.locator('nodel-fader[orientation="horizontal"]')] as const;
}

async function expectFocusIsNotClipped(control: Locator) {
  const result = await control.evaluate((element) => {
    const splitShadowLayers = (shadow: string) => {
      const layers: string[] = [];
      let depth = 0;
      let start = 0;
      for (let index = 0; index < shadow.length; index += 1) {
        const character = shadow.charAt(index);
        if (character === '(') depth += 1;
        if (character === ')') depth -= 1;
        if (character === ',' && depth === 0) {
          layers.push(shadow.slice(start, index).trim());
          start = index + 1;
        }
      }
      layers.push(shadow.slice(start).trim());
      return layers.filter(Boolean);
    };

    const parseColorAlpha = (color: string) => {
      const normalized = color.trim().toLowerCase();
      if (normalized === 'transparent') return 0;
      const body = normalized.match(/^[a-z]+\((.*)\)$/)?.[1];
      if (!body) return 1;
      const alphaToken = body.includes('/') ? body.split('/').at(-1) : body.split(',').length === 4 ? body.split(',').at(-1) : null;
      if (!alphaToken) return 1;
      const alpha = Number.parseFloat(alphaToken);
      if (Number.isFinite(alpha)) return alphaToken.includes('%') ? alpha / 100 : alpha;
      return 1;
    };

    const parseShadowExtents = (layer: string) => {
      if (/(^|\s)inset(\s|$)/i.test(layer)) return null;
      const color = layer.match(/(?:rgba?|hsla?)\([^)]*\)|\btransparent\b/i)?.[0];
      if (color && parseColorAlpha(color) <= 0) return null;
      const lengths = [...layer.replace(/(?:rgba?|hsla?)\([^)]*\)/gi, '').matchAll(/(-?\d*\.?\d+)px/g)]
        .map((match) => Number.parseFloat(match[1] ?? ''));
      if (lengths.length < 2) return null;
      const [offsetX = 0, offsetY = 0, rawBlur = 0, spread = 0] = lengths;
      const blur = Math.max(0, rawBlur);
      const blurAndSpread = blur + spread;
      const extents = {
        bottom: Math.max(0, blurAndSpread + offsetY),
        left: Math.max(0, blurAndSpread - offsetX),
        right: Math.max(0, blurAndSpread + offsetX),
        top: Math.max(0, blurAndSpread - offsetY)
      };
      return Object.values(extents).some((extent) => extent > 0) ? extents : null;
    };

    const style = getComputedStyle(element);
    const hasFocusVisible = element.matches(':focus-visible');
    const outlineWidth = Number.parseFloat(style.outlineWidth);
    const outlineOffset = Number.parseFloat(style.outlineOffset);
    const hasOutline = hasFocusVisible
      && style.outlineStyle !== 'none'
      && Number.isFinite(outlineWidth)
      && outlineWidth > 0
      && parseColorAlpha(style.outlineColor) > 0;

    const shadowLayers = hasFocusVisible && style.boxShadow !== 'none'
      ? splitShadowLayers(style.boxShadow).map((layer) => parseShadowExtents(layer)).filter((layer) => layer !== null)
      : [];
    const hasOuterShadow = shadowLayers.length > 0;

    const focusExtents = { bottom: 0, left: 0, right: 0, top: 0 };
    if (hasOutline && Number.isFinite(outlineOffset)) {
      const extent = Math.max(0, outlineWidth + outlineOffset);
      focusExtents.top = extent;
      focusExtents.right = extent;
      focusExtents.bottom = extent;
      focusExtents.left = extent;
    }
    for (const layer of shadowLayers) {
      focusExtents.top = Math.max(focusExtents.top, layer.top);
      focusExtents.right = Math.max(focusExtents.right, layer.right);
      focusExtents.bottom = Math.max(focusExtents.bottom, layer.bottom);
      focusExtents.left = Math.max(focusExtents.left, layer.left);
    }

    const rect = element.getBoundingClientRect();
    const expanded = {
      bottom: rect.bottom + focusExtents.bottom,
      left: rect.left - focusExtents.left,
      right: rect.right + focusExtents.right,
      top: rect.top - focusExtents.top
    };
    const clippingFailures: string[] = [];
    if (focusExtents.top > 0 || focusExtents.right > 0 || focusExtents.bottom > 0 || focusExtents.left > 0) {
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        const ancestorRect = ancestor.getBoundingClientRect();
        const clipsX = ancestorStyle.overflowX !== 'visible';
        const clipsY = ancestorStyle.overflowY !== 'visible';
        if ((clipsX && (expanded.left < ancestorRect.left || expanded.right > ancestorRect.right))
          || (clipsY && (expanded.top < ancestorRect.top || expanded.bottom > ancestorRect.bottom))) {
          clippingFailures.push(`${ancestor.tagName.toLowerCase()}.${ancestor.className}`);
        }
      }
    }
    return {
      clippingFailures,
      hasVisibleFocus: hasOutline || hasOuterShadow,
      insideViewport: rect.left >= 0 && rect.top >= 0
        && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight
    };
  });
  expect(result.hasVisibleFocus).toBe(true);
  expect(result.insideViewport).toBe(true);
  expect(result.clippingFailures).toEqual([]);
}

test.describe('retained control and layout parity', () => {
  test('hides disabled custom palette fields while keeping the native picker usable', async ({ page }) => {
    await openCatalogue(page, 'Palette');
    await page.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.dataset.paletteHiddenRegression = '';
      fixture.innerHTML = '<nodel-palette label="Colour"></nodel-palette>';
      document.body.append(fixture);
    });

    const palette = page.locator('[data-palette-hidden-regression] nodel-palette');
    const custom = palette.locator('.nodel-palette-custom');
    const colorInput = palette.locator('.nodel-palette-custom-input');
    const valueLabel = palette.locator('.nodel-palette-value-label');
    const valueError = palette.locator('.nodel-palette-value-error');

    await expect(palette).toHaveAttribute('data-picker', 'off');
    await expect(custom).toBeHidden();
    await expect(custom).toHaveCSS('display', 'none');
    await expect(colorInput).toBeHidden();
    await expect(palette.locator('.nodel-palette-custom-button')).toBeHidden();
    await expect(valueLabel).toBeHidden();
    await expect(valueError).toBeHidden();

    await palette.evaluate((element) => element.setAttribute('picker', 'native'));
    await expect(custom).toBeVisible();
    await expect(colorInput).toBeVisible();
    await colorInput.fill('#123456');
    await palette.locator('.nodel-palette-custom-button').click();
    await expect(palette).toHaveAttribute('value', '#123456');

    await palette.evaluate((element) => element.setAttribute('value-field', 'hidden'));
    await expect(valueLabel).toBeHidden();
    await expect(valueLabel).toHaveCSS('display', 'none');
    await expect(palette.locator('.nodel-palette-value-input')).toBeHidden();
  });

  test('formats live palette values and renders partial compact states', async ({ page }, testInfo) => {
    const screenshotOptions = { maxDiffPixels: testInfo.project.name === 'chromium-forced-colors' ? 1500 : 150 };
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await openCatalogue(page, 'Palette');
    const palette = page.locator('[data-catalogue-example="palette-native"] nodel-palette');
    await expect(palette).toHaveAttribute('data-format', 'hsl');
    await expect(palette).toHaveAttribute('data-live', 'true');
    await expect(palette).toHaveAttribute('data-value-field', 'readonly');
    await expect(palette.locator('.nodel-palette-value-input')).toHaveAttribute('readonly', '');
    await expect(palette.locator('.nodel-palette-value-label > span')).toHaveCSS('position', 'absolute');
    const customControlHeights = await palette.locator('.nodel-palette-custom-input, .nodel-palette-value-input, .nodel-palette-custom-button').evaluateAll((elements) => (
      elements.map((element) => element.getBoundingClientRect().height)
    ));
    expect(Math.max(...customControlHeights) - Math.min(...customControlHeights)).toBeLessThanOrEqual(1);
    expect(Math.min(...customControlHeights)).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => {
      const element = document.querySelector('[data-catalogue-example="palette-native"] nodel-palette');
      element?.addEventListener('nodel-palette-change', (event) => {
        (window as typeof window & { paletteChange?: unknown }).paletteChange = (event as CustomEvent).detail;
      });
    });
    await palette.locator('.nodel-palette-custom-input').fill('#ff0000');
    await expect(palette).toHaveAttribute('value', '#ff0000');
    await expect(palette.locator('.nodel-palette-value-input')).toHaveValue('hsl(0, 100%, 50%)');
    await expect.poll(() => page.evaluate(() => (window as typeof window & { paletteChange?: { arg?: unknown } }).paletteChange?.arg)).toBe('hsl(0, 100%, 50%)');
    await expect(palette.locator('.nodel-palette-custom')).toHaveScreenshot('palette-live-format.png', screenshotOptions);

    await openCatalogue(page, 'StatusIndicators');
    const indicators = page.locator('[data-catalogue-example="media-status-indicators"] nodel-status-indicator');
    await expect(indicators.nth(4)).toHaveAttribute('data-state', 'partially-on');
    await expect(indicators.nth(5)).toHaveAttribute('data-state', 'partially-off');
    await expect(indicators.nth(5)).toHaveAttribute('data-partial-tone', 'info');
    await expect(indicators.nth(5).locator('.nodel-status-indicator-label')).toHaveText('Some off');
    await expect(indicators.nth(5)).toHaveAttribute('aria-label', 'Zone state');
    await expect(page.locator('[data-catalogue-example="media-status-indicators"]')).toHaveScreenshot('partial-status-indicators.png', screenshotOptions);
    expect(requests.some((url) => /REST\/actions/.test(url))).toBe(false);
  });

  test('auto-places select panels without changing keyboard or source order', async ({ page }, testInfo) => {
    const screenshotOptions = { maxDiffPixels: testInfo.project.name === 'chromium-forced-colors' ? 1500 : 150 };
    await openCatalogue(page, 'Select');
    const sourceSelect = page.locator('[data-catalogue-example="select-options"] nodel-select');
    for (const value of ['HDMI 2', 'USB-C']) {
      await sourceSelect.locator('.nodel-select-trigger').click();
      await sourceSelect.locator(`nodel-button[value="${value}"] button`).click();
    }
    await sourceSelect.locator('.nodel-select-trigger').click();
    const sourceOptionStates = await sourceSelect.locator('nodel-button').evaluateAll((options) => options.map((option) => ({
      active: option.hasAttribute('active'),
      tone: option.getAttribute('tone'),
      variant: option.getAttribute('variant')
    })));
    expect(sourceOptionStates).toEqual([
      { active: false, tone: null, variant: null },
      { active: false, tone: null, variant: null },
      { active: true, tone: 'soft', variant: 'primary' }
    ]);
    await sourceSelect.locator('.nodel-select-trigger').click();
    await page.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.id = 'placement-fixture';
      fixture.className = 'nodel-panel';
      fixture.style.cssText = 'position:fixed;left:1rem;right:1rem;bottom:1rem;z-index:60;padding-top:12rem';
      fixture.innerHTML = `
        <nodel-select placement="auto" label="Placement example">
          <nodel-button value="first">First</nodel-button>
          <nodel-button value="second">Second</nodel-button>
          <nodel-button value="third">Third</nodel-button>
        </nodel-select>
      `;
      document.querySelector('nodel-app')?.append(fixture);
    });
    const fixture = page.locator('#placement-fixture');
    const select = fixture.locator('nodel-select');
    const trigger = select.locator('.nodel-select-trigger');
    await trigger.click();
    await expect(select).toHaveAttribute('data-placement', 'top');
    const topGeometry = await page.evaluate(() => {
      const triggerRect = document.querySelector('#placement-fixture .nodel-select-trigger')!.getBoundingClientRect();
      const panelRect = document.querySelector('#placement-fixture .nodel-select-panel')!.getBoundingClientRect();
      return { panelBottom: Math.round(panelRect.bottom), triggerTop: Math.round(triggerRect.top) };
    });
    expect(topGeometry.panelBottom).toBeLessThanOrEqual(topGeometry.triggerTop);
    expect(await select.locator('nodel-button').allTextContents()).toEqual(['First', 'Second', 'Third']);
    await expect(fixture).toHaveScreenshot('select-auto-top.png', screenshotOptions);

    await fixture.evaluate((element) => {
      (element as HTMLElement).style.top = '6rem';
      (element as HTMLElement).style.bottom = 'auto';
      window.dispatchEvent(new Event('scroll'));
    });
    await expect(select).toHaveAttribute('data-placement', 'bottom');

    await fixture.evaluate((element) => element.remove());
    await page.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.id = 'growth-placement-fixture';
      fixture.style.cssText = 'position:fixed;left:1rem;right:1rem;top:calc(100vh - 10rem);z-index:60';
      fixture.innerHTML = '<nodel-select placement="auto" label="Growing options"><nodel-button>First</nodel-button></nodel-select>';
      document.querySelector('nodel-app')?.append(fixture);
    });
    const growingSelect = page.locator('#growth-placement-fixture nodel-select');
    await growingSelect.locator('.nodel-select-trigger').click();
    await expect(growingSelect).toHaveAttribute('data-placement', 'bottom');
    await growingSelect.locator('.nodel-select-panel').evaluate((panel) => {
      for (let index = 2; index <= 12; index += 1) {
        const option = document.createElement('nodel-button');
        option.textContent = `Option ${index}`;
        panel.append(option);
      }
    });
    await expect(growingSelect).toHaveAttribute('data-placement', 'top');
    await page.locator('#growth-placement-fixture').evaluate((element) => element.remove());

    await openCatalogue(page, 'RowsColumns');
    const columns = page.locator('[data-catalogue-example="layout-responsive"] nodel-row').first().locator('nodel-column');
    expect(await columns.evaluateAll((elements) => elements.map((element) => element.textContent?.trim()))).toEqual(['Primary content', 'Supporting content']);
    const orders = await columns.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).order));
    const mobile = page.viewportSize()!.width < 768;
    expect(orders).toEqual(mobile ? ['2', '1'] : ['0', '0']);
    await expect(page.locator('[data-catalogue-example="layout-responsive"] nodel-row').first()).toHaveScreenshot('responsive-column-order.png', screenshotOptions);
  });

  test('keeps semantic button tiers and node-menu icon controls geometrically safe', async ({ page }) => {
    await page.goto('/nodel.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-app')).toBeVisible();

    await page.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.dataset.geometryContract = 'semantic-buttons';
      fixture.style.cssText = 'position:fixed;left:0;top:0;display:flex;gap:4px;z-index:100';
      fixture.innerHTML = `
        <button class="nodel-button" type="button">Standard</button>
        <button class="nodel-button nodel-button-compact" type="button">Compact</button>
        <button class="nodel-button nodel-button-touch" type="button">Touch</button>
      `;
      document.body.append(fixture);
    });

    const tierGeometry = await page.locator('[data-geometry-contract="semantic-buttons"] button').evaluateAll((buttons) => (
      buttons.map((button) => ({
        height: button.getBoundingClientRect().height,
        minHeight: getComputedStyle(button).minHeight
      }))
    ));
    expect(tierGeometry.map(({ minHeight }) => minHeight)).toEqual(['44px', '36px', '56px']);
    expect(tierGeometry[0]?.height).toBeGreaterThanOrEqual(44);
    expect(tierGeometry[1]?.height).toBeGreaterThanOrEqual(36);
    expect(tierGeometry[2]?.height).toBeGreaterThanOrEqual(56);

    const trigger = page.locator('[data-node-menu-open]');
    await expect(trigger).toBeVisible();
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(triggerBox?.width).toBeGreaterThanOrEqual(44);
    expect(triggerBox?.height).toBeGreaterThanOrEqual(44);
    expect(triggerBox?.width).toBeCloseTo(triggerBox?.height ?? 0, 0);

    await trigger.click();
    const close = page.locator('[data-node-menu-close]');
    await expect(close).toBeVisible();
    const closeBox = await close.boundingBox();
    expect(closeBox).not.toBeNull();
    expect(closeBox?.width).toBeGreaterThanOrEqual(44);
    expect(closeBox?.height).toBeGreaterThanOrEqual(44);
    expect(closeBox?.width).toBeCloseTo(closeBox?.height ?? 0, 0);
  });

  test('grows vertical fader tracks while preserving intrinsic and explicit sizing', async ({ page }) => {
    await page.goto('/nodel.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nodel-app')).toBeVisible();

    await page.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.dataset.geometryContract = 'vertical-fader-height';
      fixture.style.cssText = 'position:fixed;left:0;top:0;width:48rem;height:36rem;display:flex;gap:1rem;align-items:stretch;padding:1rem;z-index:100';
      fixture.innerHTML = `
        <nodel-group label="Tall nudged" style="height:32rem;width:10rem">
          <nodel-fader nudge="5">
            <nodel-meter value="50"></nodel-meter>
            <nodel-status-indicator state="on" label="Active"></nodel-status-indicator>
            <nodel-button>Mute</nodel-button>
          </nodel-fader>
        </nodel-group>
        <div data-fader-slot="plain" style="height:32rem;width:10rem">
          <nodel-fader></nodel-fader>
        </div>
        <div data-fader-slot="explicit" style="height:32rem;width:10rem">
          <nodel-fader nudge="5" style="--nodel-fader-length:10rem"></nodel-fader>
        </div>
        <div data-fader-slot="explicit-plain" style="height:32rem;width:10rem">
          <nodel-fader style="--nodel-fader-length-no-increment:9rem"></nodel-fader>
        </div>
      `;
      document.body.append(fixture);

      const intrinsic = document.createElement('div');
      intrinsic.dataset.faderSlot = 'intrinsic';
      intrinsic.style.cssText = 'position:absolute;left:-10000px;top:0;display:flex;gap:1rem;align-items:flex-start';
      intrinsic.innerHTML = '<nodel-fader nudge="5"></nodel-fader><nodel-fader></nodel-fader>';
      fixture.append(intrinsic);

      const floor = document.createElement('div');
      floor.dataset.faderSlot = 'floor';
      floor.style.cssText = 'position:absolute;left:-10000px;top:20rem;display:flex;gap:1rem';
      floor.innerHTML = '<nodel-fader nudge="5" style="--nodel-fader-length:2rem"></nodel-fader><nodel-fader style="--nodel-fader-length-no-increment:2rem"></nodel-fader>';
      fixture.append(floor);

      const horizontal = document.createElement('nodel-fader');
      horizontal.setAttribute('orientation', 'horizontal');
      horizontal.dataset.faderSlot = 'horizontal';
      horizontal.style.cssText = 'position:absolute;left:0;top:34rem;width:12rem;height:2.5rem';
      fixture.append(horizontal);
    });

    const geometry = await page.evaluate(() => {
      const root = document.querySelector('[data-geometry-contract="vertical-fader-height"]')!;
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const track = (selector: string) => root.querySelector(`${selector} .nodel-fader-track`)!.getBoundingClientRect();
      const nudged = root.querySelector('nodel-group nodel-fader')!;
      const control = nudged.querySelector('.nodel-fader-control')!.getBoundingClientRect();
      const up = nudged.querySelector('.nodel-fader-nudge-up')!.getBoundingClientRect();
      const down = nudged.querySelector('.nodel-fader-nudge-down')!.getBoundingClientRect();
      const plain = root.querySelector('[data-fader-slot="plain"] nodel-fader')!;
      const plainControl = plain.querySelector('.nodel-fader-control')!.getBoundingClientRect();
      const rail = nudged.querySelector('.nodel-fader-rail')!.getBoundingClientRect();
      const railChildren = [...nudged.querySelectorAll('.nodel-fader-rail > *')].map((child) => {
        const childRect = child.getBoundingClientRect();
        return { top: childRect.top, bottom: childRect.bottom, left: childRect.left, right: childRect.right };
      });
      const intrinsic = root.querySelector('[data-fader-slot="intrinsic"]')!;
      const intrinsicControls = [...intrinsic.querySelectorAll('nodel-fader .nodel-fader-control')].map((controlNode) => controlNode.getBoundingClientRect());
      const nudgedTrack = nudged.querySelector<HTMLElement>('.nodel-fader-track')!;
      nudgedTrack.focus();
      const floorTracks = [...root.querySelectorAll('[data-fader-slot="floor"] .nodel-fader-track')]
        .map((trackNode) => trackNode.getBoundingClientRect().height);
      return {
        control: { top: control.top, bottom: control.bottom, left: control.left, right: control.right },
        buttons: { top: up.top, bottom: down.bottom },
        plainControl: { top: plainControl.top, bottom: plainControl.bottom },
        plainTrack: track('[data-fader-slot="plain"] nodel-fader'),
        nudgedTrack: { top: nudgedTrack.getBoundingClientRect().top, bottom: nudgedTrack.getBoundingClientRect().bottom, height: nudgedTrack.getBoundingClientRect().height },
        explicitTrack: track('[data-fader-slot="explicit"] nodel-fader').height,
        explicitPlainTrack: track('[data-fader-slot="explicit-plain"] nodel-fader').height,
        intrinsicControls,
        rail: { top: rail.top, bottom: rail.bottom, left: rail.left, right: rail.right },
        railChildren,
        floorTracks,
        horizontal: {
          control: rect('[data-fader-slot="horizontal"] .nodel-fader-control'),
          track: rect('[data-fader-slot="horizontal"] .nodel-fader-track')
        }
      };
    });

    expect(geometry.buttons.top).toBeCloseTo(geometry.control.top, 0);
    expect(geometry.buttons.bottom).toBeCloseTo(geometry.control.bottom, 0);
    expect(geometry.nudgedTrack.height).toBeGreaterThan(192);
    expect(geometry.nudgedTrack.top).toBeGreaterThanOrEqual(geometry.control.top - 1);
    expect(geometry.nudgedTrack.bottom).toBeLessThanOrEqual(geometry.control.bottom + 1);
    expect(geometry.plainTrack.height).toBeGreaterThan(192);
    expect(geometry.plainTrack.top).toBeCloseTo(geometry.plainControl.top, 0);
    expect(geometry.plainTrack.bottom).toBeCloseTo(geometry.plainControl.bottom, 0);
    expect(geometry.intrinsicControls[0]?.height).toBeCloseTo(geometry.intrinsicControls[1]?.height ?? 0, 0);
    for (const child of geometry.railChildren) {
      expect(child.top).toBeGreaterThanOrEqual(geometry.rail.top - 1);
      expect(child.bottom).toBeLessThanOrEqual(geometry.rail.bottom + 1);
      expect(child.left).toBeGreaterThanOrEqual(geometry.rail.left - 1);
      expect(child.right).toBeLessThanOrEqual(geometry.rail.right + 1);
    }
    for (let index = 1; index < geometry.railChildren.length; index += 1) {
      expect(geometry.railChildren[index]?.top).toBeGreaterThanOrEqual((geometry.railChildren[index - 1]?.bottom ?? 0) - 1);
    }
    expect(geometry.rail.left).toBeGreaterThanOrEqual(geometry.control.right - 1);
    expect(geometry.floorTracks[0]).toBeCloseTo(128, 0);
    expect(geometry.floorTracks[1]).toBeCloseTo(128, 0);
    expect(geometry.explicitTrack).toBeCloseTo(160, 0);
    expect(geometry.explicitPlainTrack).toBeCloseTo(144, 0);
    expect(geometry.horizontal.track.height).toBeCloseTo(40, 0);
    expect(geometry.horizontal.track.width).toBeCloseTo(geometry.horizontal.control.width, 0);
    expect(geometry.horizontal.track.left).toBeCloseTo(geometry.horizontal.control.left, 0);
    expect(geometry.horizontal.track.right).toBeCloseTo(geometry.horizontal.control.right, 0);
    await expectFocusIsNotClipped(page.locator('[data-geometry-contract="vertical-fader-height"] nodel-group .nodel-fader-track'));
  });

  test('keeps mixer caps, slot fill, and below readout aligned on both axes', async ({ page }) => {
    const faders = await mountMixerFaders(page);
    for (const [index, fader] of faders.entries()) {
      const track = fader.getByRole('slider');
      for (const value of [0, 100, 50]) {
        await fader.evaluate((host, next) => host.setAttribute('value', String(next)), value);
        const geometry = await track.evaluate((element, vertical) => {
          const track = element.getBoundingClientRect();
          const thumb = element.querySelector('.nodel-fader-thumb')!;
          const cap = thumb.getBoundingClientRect();
          const fill = element.querySelector('.nodel-fader-fill')!.getBoundingClientRect();
          const slot = getComputedStyle(element, '::before');
          const stripe = getComputedStyle(thumb, '::after');
          const capStyle = getComputedStyle(thumb);
          const along = vertical ? 'height' : 'width';
          const across = vertical ? 'width' : 'height';
          const near = vertical ? 'top' : 'left';
          const crossNear = vertical ? 'left' : 'top';
          return {
            // A rounded hit area can miss the corners despite a full-size bounding box.
            edgeHits: [track.left + 1, track.right - 1].every((x) =>
              [track.top + 1, track.bottom - 1].every((y) => element.contains(document.elementFromPoint(x, y)))),
            hitWidth: track[across], capWidth: cap[across], capLength: cap[along], fillWidth: fill[across],
            slotWidth: parseFloat(slot[across]), slotInset: parseFloat(slot[crossNear]),
            stripeWidth: parseFloat(stripe[across]), stripeThickness: parseFloat(stripe[along]),
            stripeOffset: parseFloat(stripe[near]) + parseFloat(capStyle[vertical ? 'borderTopWidth' : 'borderLeftWidth']),
            crossOffset: cap[crossNear] + cap[across] / 2 - (track[crossNear] + track[across] / 2),
            fillEnd: vertical ? fill.top : fill.right,
            capCenter: cap[near] + cap[along] / 2,
            travel: track[along] - 30,
            origin: vertical ? track.bottom - 15 : track.left + 15
          };
        }, index === 0);
        expect(geometry.edgeHits).toBe(true);
        expect(geometry.hitWidth).toBeGreaterThanOrEqual(44);
        expect(geometry.capWidth).toBeCloseTo(44, 0);
        expect(geometry.capLength).toBeCloseTo(26, 0);
        expect(geometry.fillWidth).toBeCloseTo(8, 0);
        expect(geometry.slotWidth).toBeCloseTo(8, 0);
        expect(geometry.slotInset + geometry.slotWidth / 2).toBeCloseTo(geometry.hitWidth / 2, 0);
        expect(geometry.stripeWidth).toBeGreaterThan(26);
        expect(geometry.stripeThickness).toBeCloseTo(2, 0);
        expect(geometry.stripeOffset + geometry.stripeThickness / 2).toBeCloseTo(geometry.capLength / 2, 0);
        expect(geometry.crossOffset).toBeCloseTo(0, 0);
        expect(geometry.capCenter).toBeCloseTo(geometry.origin + (index === 0 ? -1 : 1) * value / 100 * geometry.travel, 0);
        expect(geometry.fillEnd).toBeCloseTo(geometry.capCenter, 0);
      }

      await fader.getByRole('button', { name: 'Decrease' }).focus();
      await page.keyboard.press('Tab');
      await expect(track).toBeFocused();
      await expectFocusIsNotClipped(track);

      const readout = fader.locator('.nodel-fader-control > .nodel-fader-readout');
      const meter = fader.locator('.nodel-fader-rail > nodel-meter');
      const layout = () => fader.locator('.nodel-fader-control').evaluate((control) => {
        const rect = control.getBoundingClientRect();
        const readout = control.querySelector('.nodel-fader-readout')!.getBoundingClientRect();
        const row = [...control.querySelectorAll('.nodel-fader-nudge, .nodel-fader-track')].map((child) => child.getBoundingClientRect());
        return {
          rowBottom: Math.max(...row.map((child) => child.bottom)),
          rowTop: Math.min(...row.map((child) => child.top)),
          bottom: rect.bottom, center: rect.left + rect.width / 2,
          readoutTop: readout.top, readoutCenter: readout.left + readout.width / 2,
          gap: parseFloat(getComputedStyle(control).rowGap)
        };
      });
      await expect(meter).toBeVisible();
      await expect(readout).toHaveText('50%');
      await expect(readout).toHaveCSS('text-align', 'center');
      const before = await layout();
      expect(before.readoutTop - before.rowBottom).toBeCloseTo(before.gap, 0);
      expect(before.readoutCenter).toBeCloseTo(before.center, 0);
      if (index === 1) expect(before.rowBottom - before.rowTop).toBeCloseTo(44, 0);

      await fader.getByRole('button', { name: 'Increase' }).click();
      await expect(readout).toHaveText('55%');
      const after = await layout();
      expect(after.readoutTop).toBeCloseTo(before.readoutTop, 0);
      expect(after.readoutCenter).toBeCloseTo(before.readoutCenter, 0);

      await fader.evaluate((element) => element.setAttribute('readout', 'hide'));
      await expect(readout).toBeHidden();
      await expect(meter).toBeVisible();
      await expect(track).toHaveAttribute('aria-valuetext', '55%');
      const hidden = await layout();
      expect(hidden.bottom - hidden.rowBottom).toBeCloseTo(0, 0);
    }
  });

  test('drags the mixer cap from its overhang without a pointer-down jump', async ({ page }) => {
    const faders = await mountMixerFaders(page);
    for (const [index, fader] of faders.entries()) {
      await fader.evaluate((element) => {
        element.setAttribute('value', '0');
        element.setAttribute('tone', 'outline');
      });
      const track = fader.getByRole('slider');
      const slotBorder = () => track.evaluate((element) => getComputedStyle(element, '::before').borderTopColor);
      const normalBorder = await slotBorder();
      await expect(track).toHaveCSS('border-top-width', '0px');
      expect(await track.evaluate((element) => getComputedStyle(element, '::before').borderTopWidth)).toBe('2px');
      const geometry = await track.evaluate((element, vertical) => {
        const track = element.getBoundingClientRect();
        const cap = element.querySelector('.nodel-fader-thumb')!.getBoundingClientRect();
        const travel = (vertical ? track.height : track.width) - 26 - 4;
        return vertical
          ? { start: { x: cap.left + 3, y: cap.top + cap.height / 2 }, end: { x: cap.left + 3, y: cap.top + cap.height / 2 - travel }, outsideSlot: cap.left + 3 < track.left + track.width / 2 - 4 }
          : { start: { x: cap.left + cap.width / 2, y: cap.top + 3 }, end: { x: cap.left + cap.width / 2 + travel, y: cap.top + 3 }, outsideSlot: cap.top + 3 < track.top + track.height / 2 - 4 };
      }, index === 0);
      expect(geometry.outsideSlot).toBe(true);
      await page.mouse.move(geometry.start.x, geometry.start.y);
      await page.mouse.down();
      await expect(fader).toHaveAttribute('value', '0');
      if (!await page.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
        expect(await slotBorder()).not.toBe(normalBorder);
        expect(await slotBorder()).toBe(await track.evaluate((element) => getComputedStyle(element.querySelector('.nodel-fader-thumb')!, '::after').backgroundColor));
      }
      await page.mouse.move(geometry.end.x, geometry.end.y, { steps: 8 });
      await page.mouse.up();
      await expect(fader).toHaveAttribute('value', '100');
      expect(await slotBorder()).toBe(normalBorder);
    }
  });

  test('keeps narrow horizontal faders draggable when nudges wrap', async ({ page }) => {
    const [, fader] = await mountMixerFaders(page);
    await fader.evaluate((host) => {
      host.setAttribute('style', 'width:116px;height:auto');
      host.setAttribute('readout-position', 'below');
      host.setAttribute('value', '100');
    });
    const track = fader.getByRole('slider');
    const drag = async (readout: string, target: number) => {
      await fader.evaluate((host, mode) => host.setAttribute('readout', mode), readout);
      const geometry = await track.evaluate((slider) => {
        const rect = slider.getBoundingClientRect();
        const cap = slider.querySelector('.nodel-fader-thumb')!.getBoundingClientRect();
        const nudges = [...slider.parentElement!.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
        return {
          width: rect.width,
          contained: cap.left >= rect.left && cap.right <= rect.right,
          clear: nudges.every((button) => button.right <= rect.left || button.left >= rect.right || button.top >= rect.bottom || button.bottom <= rect.top),
          x: cap.left + cap.width / 2, y: cap.top + 3,
          travel: rect.width - cap.width - 4
        };
      });
      expect(geometry.width).toBeGreaterThanOrEqual(44);
      expect(geometry.travel).toBeGreaterThan(0);
      expect(geometry.contained).toBe(true);
      expect(geometry.clear).toBe(true);
      await page.mouse.move(geometry.x, geometry.y);
      await page.mouse.down();
      await page.mouse.move(geometry.x + (target ? 1 : -1) * geometry.travel, geometry.y, { steps: 4 });
      await page.mouse.up();
      await expect(fader).toHaveAttribute('value', String(target));
    };
    for (const visual of ['mixer', 'default']) {
      await fader.evaluate((host, mode) => host.setAttribute('visual', mode), visual);
      await drag('show', 0);
      await drag('hide', 100);
    }
    await fader.evaluate((host) => host.removeAttribute('readout-position'));
    await expect(track).toHaveCSS('width', '10px');
  });

  test('keeps the default fader independent inside a mixer rail', async ({ page }) => {
    const [, mixer] = await mountMixerFaders(page);
    await mixer.evaluate((host) => host.setAttribute('tone', 'outline'));
    await mixer.locator('.nodel-fader-rail').evaluate((rail) => {
      rail.innerHTML = '<nodel-fader label="Nested" value="25" style="height:14rem;width:8rem"></nodel-fader>';
    });
    const inner = page.locator('nodel-fader[label="Nested"]');
    const track = inner.getByRole('slider');
    await expect(inner).toHaveAttribute('data-visual', 'default');
    await expect(track).toHaveCSS('width', '40px');
    await expect(track).toHaveCSS('border-top-width', '1px');
    const thumb = track.locator('.nodel-fader-thumb');
    await expect(thumb).toHaveCSS('width', '36px');
    await expect(thumb).toHaveCSS('height', '36px');
    expect(await track.evaluate((element) => getComputedStyle(element, '::before').content)).toBe('none');
    expect(await thumb.evaluate((element) => getComputedStyle(element, '::after').content)).toBe('none');
    await expect(track.locator('.nodel-fader-readout')).toHaveText('25%');
    await expect(mixer.getByRole('slider', { name: 'Horizontal' })).toHaveCSS('height', '44px');
  });

  test('keeps populated nested fader rails on their own axis and alignment', async ({ page }) => {
    await mountMixerFaders(page);
    const outer = page.locator('nodel-fader[label="Vertical"]');
    const rail = ':scope > .nodel-fader-shell > .nodel-fader-body > .nodel-fader-rail';
    const outerRail = outer.locator(rail);
    await outer.evaluate((host) => {
      host.setAttribute('style', 'width:100%;height:20rem');
      host.setAttribute('compound-align', 'center');
    });
    await outerRail.evaluate((element) => {
      element.innerHTML = `<nodel-fader orientation="horizontal" style="height:14rem;width:12rem">
        <span>One</span><span>Two</span>
      </nodel-fader>`;
    });
    const inner = outerRail.locator('nodel-fader');
    const innerRail = inner.locator(rail);
    await expect(innerRail.locator('span')).toHaveCount(2);
    await expect(outerRail).toHaveCSS('flex-direction', 'column');
    await expect(outerRail).toHaveCSS('justify-content', 'center');
    await expect(innerRail).toHaveCSS('flex-direction', 'row');
    await expect(innerRail).toHaveCSS('flex-wrap', 'wrap');
    // Check the painted alignment, independent of flex-end/flow-end serialization.
    const gaps = () => innerRail.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const first = element.firstElementChild!.getBoundingClientRect();
      const last = element.lastElementChild!.getBoundingClientRect();
      return { left: first.left - rect.left, right: rect.right - last.right, top: first.top - rect.top, bottom: rect.bottom - last.bottom };
    });
    const horizontal = await gaps();
    expect(horizontal.left).toBeGreaterThan(0);
    expect(horizontal.right).toBeCloseTo(0, 0);

    await outer.evaluate((host) => host.setAttribute('orientation', 'horizontal'));
    await inner.evaluate((host) => {
      host.setAttribute('orientation', 'vertical');
      host.setAttribute('compound-align', 'start');
    });
    await expect(outerRail).toHaveCSS('flex-direction', 'row');
    await expect(outerRail).toHaveCSS('justify-content', 'center');
    await expect(innerRail).toHaveCSS('flex-direction', 'column');
    await expect(innerRail).toHaveCSS('flex-wrap', 'nowrap');
    const vertical = await gaps();
    expect(vertical.top).toBeCloseTo(0, 0);
    expect(vertical.bottom).toBeGreaterThan(0);
  });

  test('keeps mixer borders and keyboard focus visible in increased contrast', async ({ page }) => {
    await page.emulateMedia({ contrast: 'more', forcedColors: 'none' });
    const [fader] = await mountMixerFaders(page);
    const track = fader.getByRole('slider');
    expect(await track.evaluate((element) => {
      const foreground = `rgb(${getComputedStyle(element).getPropertyValue('--nodel-fg').trim().split(/\s+/).join(', ')})`;
      const slot = getComputedStyle(element, '::before');
      const cap = getComputedStyle(element.querySelector('.nodel-fader-thumb')!);
      return {
        trackWidth: getComputedStyle(element).borderTopWidth,
        slotBorder: slot.borderTopColor === foreground && slot.borderTopWidth !== '0px',
        capBorder: cap.borderTopColor === foreground && cap.borderTopWidth !== '0px'
      };
    })).toEqual({ trackWidth: '0px', slotBorder: true, capBorder: true });

    await fader.getByRole('button', { name: 'Decrease' }).focus();
    await page.keyboard.press('Tab');
    await expect(track).toBeFocused();
    await expect(track).toHaveCSS('outline-width', '3px');
  });

  test('keeps mixer slot, cap, and focus distinct in forced colours', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-forced-colors', 'Forced-colour checks run in the dedicated project.');
    const [fader] = await mountMixerFaders(page);
    const track = fader.getByRole('slider');
    const readColours = () => track.evaluate((element) => {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;background:Canvas;border:1px solid CanvasText';
      document.body.append(probe);
      const system = getComputedStyle(probe);
      const canvas = system.backgroundColor;
      const canvasText = system.borderTopColor;
      probe.remove();
      const thumb = element.querySelector('.nodel-fader-thumb')!;
      const thumbStyle = getComputedStyle(thumb);
      const stripe = getComputedStyle(thumb, '::after');
      return {
        canvas,
        canvasText,
        slot: getComputedStyle(element, '::before').backgroundColor,
        slotBorder: getComputedStyle(element, '::before').borderTopColor,
        fill: getComputedStyle(element.querySelector('.nodel-fader-fill')!).backgroundColor,
        thumb: thumbStyle.backgroundColor,
        thumbBorder: thumbStyle.borderTopColor,
        thumbAdjust: thumbStyle.forcedColorAdjust,
        stripe: stripe.backgroundColor,
        stripeAdjust: stripe.forcedColorAdjust
      };
    });
    for (const { colorScheme, contrast: preferredContrast } of [
      { colorScheme: 'light', contrast: 'no-preference' },
      { colorScheme: 'dark', contrast: 'no-preference' },
      { colorScheme: 'dark', contrast: 'more' }
    ] as const) {
      await page.emulateMedia({ forcedColors: 'active', colorScheme, contrast: preferredContrast });
      const colours = await readColours();
      expect(colours.thumb).toBe(colours.canvas);
      expect(colours.thumbBorder).toBe(colours.canvasText);
      expect(colours.stripe).toBe(colours.canvasText);
      expect(colours.slot).toBe(colours.canvas);
      expect(colours.slotBorder).toBe(colours.canvasText);
      expect(colours.fill).toBe(colours.canvasText);
      expect(colours.thumbAdjust).toBe('none');
      expect(colours.stripeAdjust).toBe('none');

      // Sample painted pixels: system colours such as Highlight can be translucent.
      const png = PNG.sync.read(await track.screenshot({ scale: 'css' }));
      const luminance = (y: number) => {
        const offset = (Math.floor(y) * png.width + Math.floor(png.width / 2)) * 4;
        const channel = (index: number) => {
          const value = png.data[offset + index]! / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
      };
      const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const middle = png.height / 2;
      expect(contrast(luminance(middle / 2), luminance(middle * 1.5)), `${colorScheme} slot and fill`).toBeGreaterThanOrEqual(3);
      expect(contrast(luminance(middle), luminance(middle + 6)), `${colorScheme} stripe and cap`).toBeGreaterThanOrEqual(3);
    }
    await fader.getByRole('button', { name: 'Decrease' }).focus();
    await page.keyboard.press('Tab');
    await expect(track).toBeFocused();
    await expect(track).toHaveCSS('outline-width', '3px');
  });
});

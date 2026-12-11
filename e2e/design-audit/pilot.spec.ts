import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { attachAuditReport, auditKeyboardFocus, auditRenderedPage, loadAuditExceptions, loadAuditPolicy, type AuditCard, type AuditException, type AuditRecord } from './runtime-audit';

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4173\/)/, (route) => route.abort());
});

async function routeNodeList(page: Page) {
  await page.route('**/REST/**', (route) => route.fulfill({ json: {} }));
  await page.route('**/REST', (route) => route.fulfill({ json: { nodes: {
    'Audit Demo': { name: 'Audit Demo', address: '/nodes/Audit%20Demo/nodel.html' },
    'Audit Second': { name: 'Audit Second', address: '/nodes/Audit%20Second/nodel.html' }
  } } }));
  await page.route('**/REST/nodeURLs', (route) => route.fulfill({ json: [
    { node: 'Audit Demo', address: 'http://127.0.0.1:4173/nodes/Audit%20Demo/nodel.html', host: 'local' },
    { node: 'Audit Second', address: 'http://127.0.0.1:4173/nodes/Audit%20Second/nodel.html', host: 'local' }
  ] }));
}

async function routeConfigBindings(page: Page) {
  await page.route('**/nodes/Demo/nodel.html', async (route) => route.fulfill({ response: await page.request.get('/nodel.html') }));
  await page.route('**/nodes/Demo/v2/**', async (route) => {
    const url = new URL(route.request().url());
    url.pathname = url.pathname.replace(/^\/nodes\/Demo/, '');
    await route.fulfill({ response: await page.request.get(url.toString()) });
  });
  await page.route('**/nodes/Demo/REST/', (route) => route.fulfill({ json: { name: 'Demo', nodes: { Demo: { name: 'Demo' } } } }));
  await page.route('**/nodes/Demo/REST/actions', (route) => route.fulfill({ json: { Start: { name: 'Start', title: 'Start' } } }));
  await page.route('**/nodes/Demo/REST/events', (route) => route.fulfill({ json: { Alert: { name: 'Alert', title: 'Alert' } } }));
  await page.route('**/nodes/Demo/REST/remote/schema', (route) => route.fulfill({ json: {
    type: 'object', properties: {
      actions: { type: 'object', properties: { Start: { type: 'object', title: 'Start binding', properties: { node: { type: 'string' }, action: { type: 'string' } } } } },
      events: { type: 'object', properties: { Alert: { type: 'object', title: 'Alert binding', properties: { node: { type: 'string' }, event: { type: 'string' } } } } }
    }
  } }));
  await page.route('**/nodes/Demo/REST/remote', (route) => route.fulfill({ json: { actions: { Start: { node: 'Demo', action: 'Start' } }, events: { Alert: { node: '', event: 'Alert' } } } }));
  await page.route('**/nodes/Demo/REST/activity?from=*', (route) => route.fulfill({ json: [] }));
  await page.route('**/nodes/Demo/REST/hasRestarted*', (route) => route.fulfill({ json: { timestamp: null } }));
  await page.route('**/REST/nodeURLsForNode', (route) => route.fulfill({ json: [{ node: 'Demo', address: 'http://127.0.0.1:4173/nodes/Demo/nodel.html' }] }));
  await page.route('**/REST/nodeURLs', (route) => route.fulfill({ json: [] }));
  await page.route('**/nodes/Demo/REST/remote/save', (route) => route.fulfill({ status: 200, body: '' }));
}

async function report(page: Page, testInfo: TestInfo, fixture: string, card: AuditCard, selectors?: string[]) {
  const policy = loadAuditPolicy();
  const options = { fixture, exceptions: loadAuditExceptions(), policy, ...(selectors ? { selectors } : {}) };
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const records = await auditRenderedPage(page, options);
  records.push(await auditKeyboardFocus(page, options));
  await attachAuditReport(testInfo, fixture, records, card, policy);
  return records;
}

test('pilot — node list records rendered design evidence', async ({ page }, testInfo) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await routeNodeList(page);
  await page.goto('/nodes.html#Locals', { waitUntil: 'domcontentloaded' });
  const list = page.locator('nodel-node-list[scope="local"] .nodel-node-list-items');
  await expect(list).toBeVisible();
  await expect(list.locator(':scope > li > a.nodel-node-list-item')).toHaveCount(2);
  await expect(list.locator(':scope > li > a.nodel-list-item, .nodel-list')).toHaveCount(0);
  await expect(list.locator('nodel-host-icon, .nodel-node-list-host')).toHaveCount(0);
  await expect(page.locator('nodel-node-list[scope="local"] .nodel-node-list-controls + .nodel-node-list-total')).toContainText(`on ${new URL(page.url()).host}`);
  await expect(page.locator('nodel-app')).toHaveAttribute('data-nodel-app', 'true');
  const records = await report(page, testInfo, 'node-list', {
    caseId: 'DA-PILOT-NODE-LIST', task: 'Inspect the populated flat local directory.',
    reset: 'Open /nodes.html#Locals; routes serve a deterministic local REST node map.',
    source: 'calibrated',
    expected: 'Two fixture rows render in the local list with ready application shell.'
  }, ['nodel-node-list[scope="local"] .nodel-node-list-items > li > .nodel-node-list-item']);
  const rowRecords = new Set(records
    .filter((record) => record.selector.includes('nodel-node-list') && /li:nth-of-type\(\d+\) > a:nth-of-type\(1\)$/.test(record.selector))
    .map((record) => record.selector));
  expect(rowRecords.size).toBe(2);
  expect(requests.every((url) => !/https?:\/\/(?!127\.0\.0\.1:4173)/.test(url))).toBe(true);
  await testInfo.attach('node-list.png', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
});

test('pilot — Config Bindings records actual administration controls', async ({ page }, testInfo) => {
  const mutations: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/\/REST\/(?:remote\/save|actions?\/)/.test(pathname) || (pathname.includes('/REST/') && /^(PUT|PATCH|DELETE)$/.test(request.method()))) {
      mutations.push(`${request.method()} ${pathname}`);
    }
  });
  await routeConfigBindings(page);
  await page.goto('/nodes/Demo/nodel.html', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-nav-page-id="Config"]').click();
  await expect(page.locator('nodel-app')).toHaveAttribute('data-nodel-app', 'true');
  await expect(page.locator('nodel-page[title="Config"][active]')).toBeVisible();
  const bindings = page.locator('nodel-bindings');
  await expect(bindings.locator('[data-bindings-row-id]')).toHaveCount(2);
  const records = await report(page, testInfo, 'config-bindings', {
    caseId: 'DA-PILOT-CONFIG-BINDINGS', task: 'Inspect saved action/event bindings and their controls.',
    reset: 'Open Demo node and activate Config; route fixtures supply schema and saved bindings.',
    source: 'calibrated',
    expected: 'The real Config page and two saved binding rows are ready; no saves or action calls occur.'
  });
  expect(records.length).toBeGreaterThan(0);
  expect(mutations).toEqual([]);
  await testInfo.attach('config-bindings.png', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
});

test('pilot — static authored touch panel records page and component evidence', async ({ page }, testInfo) => {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/v2/nodel-webui.css"><script type="module" src="/v2/nodel-webui.js"></script></head><body><nodel-app title="Design audit touch specimen"><nodel-page title="Touch specimen"><nodel-title level="1">Touch specimen</nodel-title><nodel-group label="Actions"><nodel-control-grid columns="2" fill><nodel-button data-audit-id="touch-action">Apply</nodel-button><nodel-toggle data-audit-id="touch-toggle" label="Power"></nodel-toggle><nodel-select data-audit-id="touch-select" label="Source"><nodel-button value="hdmi">HDMI</nodel-button><nodel-button value="usb">USB</nodel-button></nodel-select><nodel-stepper data-audit-id="touch-stepper" label="Level" value="2" min="0" max="10"></nodel-stepper><nodel-pad data-audit-id="touch-pad" label="Navigate"></nodel-pad><nodel-palette data-audit-id="touch-palette" label="Colour"></nodel-palette><nodel-fader data-audit-id="touch-fader" label="Volume" value="50"></nodel-fader></nodel-control-grid></nodel-group></nodel-page></nodel-app></body></html>`;
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.route('**/design-audit-touch.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto('/design-audit-touch.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('nodel-app')).toHaveAttribute('data-nodel-app', 'true');
  for (const component of ['nodel-button', 'nodel-toggle', 'nodel-select', 'nodel-stepper', 'nodel-pad', 'nodel-palette', 'nodel-fader']) {
    await expect(page.locator(component).first()).toBeVisible();
  }
  expect(requests.filter((url) => /\/REST(?:\/|$)/.test(new URL(url).pathname))).toEqual([]);
  const records = await report(page, testInfo, 'authored-touch-panel', {
    caseId: 'DA-PILOT-TOUCH-AUTHORED', task: 'Inspect a static authored touch composition using public Nodel controls.',
    reset: 'Load in-memory authored HTML; no actions, signals, or backend are configured.',
    source: 'calibrated',
    expected: 'Seven public touch components render from exact dist assets without REST traffic.'
  });
  expect(records.length).toBeGreaterThan(0);
  await testInfo.attach('authored-touch-panel.png', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
});

const id = (value: string) => `[data-audit-id="${value}"]`;
const specimen = 'mechanics-specimens';

function runtimeException(name: string, rule: string, selector: string, property: string, value: string, scope: AuditException['scope'] = { fixture: specimen }): AuditException {
  return { id: `CALIBRATION-${name}`, rule, selector, property, value, scope,
    reason: 'Exact test-only exception, not production approval.', owner: 'design-audit', evidence: 'e2e/design-audit/pilot.spec.ts',
    reviewDate: '2027-01-15', removalCondition: 'Remove with the corresponding mechanics specimen.' };
}

function requireRecord(records: AuditRecord[], rule: string, selector: string, property: string) {
  const matches = records.filter((record) => record.rule === rule && record.selector === selector && record.property === property);
  expect(matches, `${rule} ${selector} ${property}`).toHaveLength(1);
  return matches[0]!;
}

test('pilot — audit mechanics prove visible good, bad and exactly excepted specimens', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 380, height: 760 });
  // The forced-colors project still exercises the same mechanics with explicit author colors.
  const media = testInfo.project.use.forcedColors === 'active' ? 'forced-colors' : 'regular';
  const scope = { fixture: specimen, media } as const;
  await page.setContent(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
    <div class="row"><button data-audit-id="good">Good</button><button data-audit-id="bad" class="tiny">X</button>
    <button data-audit-id="excepted" class="tiny">E</button><button data-audit-id="bad-text">Bad text</button></div>
    <div class="row"><button data-audit-id="good-edge">Edge</button><div class="black"><button data-audit-id="bad-edge">Edge</button></div>
    <button data-audit-id="too-strong">Heavy</button><button data-audit-id="image">Image</button>
    <div class="black"><button data-audit-id="padding-clip">Clip</button></div></div>
    <div class="row"><button disabled data-audit-id="neutral">Neutral</button><button disabled data-audit-id="chroma">Red</button>
    <button disabled data-audit-id="wide-gamut">Wide</button></div>
    <div class="row"><button aria-pressed="true" data-audit-id="good-selection">Soft</button><button aria-selected="true" class="primary" data-audit-id="bad-selection">Selected</button>
    <button aria-current="false" class="primary" data-audit-id="not-selected">Other</button></div>
    <div class="row"><div data-task-group data-audit-id="good-group"><button class="primary">One</button><button>Other</button></div>
    <div data-task-group data-audit-id="bad-group"><button class="primary">One</button><button class="primary">Two</button></div></div>
    <div class="row"><h2 data-audit-id="good-label">Header</h2><h2 data-audit-id="bad-label" aria-label="Screen reader name"><span hidden>Hidden</span></h2>
    <div class="frame"><div class="frame"><div class="frame"><button data-audit-id="bad-nesting">Nested</button></div></div></div></div>
    <div class="row"><button class="elevated" data-audit-id="radius-a">Float A</button><button class="elevated" data-audit-id="radius-b">Float B</button></div>
    <div class="row"><div class="cover"><button data-audit-id="blocked">Below</button><span>Cover</span></div><button data-audit-id="offscreen">Off</button>
      <div data-audit-id="shadow-a"></div><div data-audit-id="shadow-b"></div></div>
  </body></html>`);
  await page.addStyleTag({ content: `
    html { --nodel-accent-fill: 18 73 186; forced-color-adjust: none; background: white; }
    body { margin: 0; padding: 12px; background: white; color: #111; font: 14px sans-serif; }
    .row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    button { box-sizing: border-box; min-width: 48px; height: 44px; padding: 0 4px; color: #111; background: white; border: 0; font: 14px/1 sans-serif; }
    button.tiny { min-width: 0; width: 12px; height: 12px; font-size: 10px; padding: 0; }
    [data-audit-id="bad-text"] { color: #aaa; }
    [data-audit-id="good-edge"] { border: 2px solid rgb(0 0 0 / 44%); }
    .black { background: black; padding: 4px; }
    [data-audit-id="bad-edge"], [data-audit-id="too-strong"], [data-audit-id="image"] { border-top: 2px solid black; }
    [data-audit-id="image"] { background-image: linear-gradient(white, #ddd); }
    [data-audit-id="padding-clip"] { border-top: 2px solid rgb(255 255 255 / 52%); background-clip: padding-box; }
    [data-audit-id="neutral"] { background: rgb(120,124,121); }
    [data-audit-id="chroma"] { background: red; }
    [data-audit-id="wide-gamut"] { background: color(display-p3 1 0 0); }
    .primary { background: rgb(18,73,186); color: white; }
    [data-audit-id="good-selection"] { background: #dde6ff; }
    h2 { margin: 0; min-width: 72px; min-height: 24px; font-size: 14px; }
    [data-audit-id="bad-label"] { background: #eee; }
    .frame { border: 1px solid #888; padding: 1px; }
    .elevated { box-shadow: 0 2px 4px #111; border-radius: 5px; }
    .cover { display: grid; }
    .cover > * { grid-area: 1 / 1; }
    .cover > span { z-index: 1; background: #ddd; }
    [data-audit-id="offscreen"] { position: relative; left: -100px; }
  ` });
  await page.evaluate(() => {
    for (const host of document.querySelectorAll('[data-audit-id^="shadow-"]')) {
      host.attachShadow({ mode: 'open' }).innerHTML = '<button data-audit-id="same" style="padding:0;width:12px;height:12px;border:0;font:10px sans-serif">S</button>';
    }
  });
  await expect(page.locator(id('bad-text'))).toBeVisible();
  await expect(page.locator(id('bad-text'))).toHaveCSS('font-size', '14px');

  const policy = loadAuditPolicy();
  const baseline = await auditRenderedPage(page, { fixture: specimen, policy });
  const cases = [
    ['DS-A11Y-GEOMETRY', 'viewport-rect', 'good', 'offscreen'],
    ['DS-A11Y-HIT', 'target-size', 'good', 'bad'],
    ['DS-A11Y-HIT', 'center-hit', 'good', 'blocked', 'false'],
    ['DS-A11Y-CONTRAST', 'color', 'good', 'bad-text', 'rgb(170, 170, 170)'],
    ['DS-AES-BOUNDARY', 'border-top-color', 'good-edge', 'bad-edge', 'rgb(0, 0, 0)'],
    ['DS-AES-DISABLED', 'background-color', 'neutral', 'chroma', 'rgb(255, 0, 0)'],
    ['DS-AES-SELECTION', 'background-color', 'good-selection', 'bad-selection', 'rgb(18, 73, 186)'],
    ['DS-AES-NESTING', 'bordered-ancestors', 'good', 'bad-nesting', '3'],
    ['DS-AES-LABEL', 'visible-text', 'good-label', 'bad-label', 'missing'],
    ['DS-AES-EMPHASIS', 'solid-primary-count', 'good-group', 'bad-group', '2'],
    ['DS-AES-RADIUS', 'border-radius', 'radius-a', 'radius-b', '9px']
  ] as const;
  await page.addStyleTag({ content: '[data-audit-id="radius-b"] { border-radius: 9px; }' });
  const bad = await auditRenderedPage(page, { fixture: specimen, policy });
  const exceptionDefinitions = cases.flatMap(([rule, property, , target, value], index) => value
    ? [runtimeException(String(index), rule, id(target), property, value, scope)] : []);
  // Independently read the fixture's current rectangle; it may vary with the configured engine.
  const offscreen = await page.locator(id('offscreen')).boundingBox();
  expect(offscreen?.x).toBeLessThan(0);
  const { x, y, width, height } = offscreen!;
  exceptionDefinitions.push(runtimeException('geometry', 'DS-A11Y-GEOMETRY', id('offscreen'), 'viewport-rect', `${x},${y},${width},${height} CSS px in 380x760 CSS px viewport`, scope));
  const shadowA = `${id('shadow-a')} >> ${id('same')}`;
  const shadowB = `${id('shadow-b')} >> ${id('same')}`;
  exceptionDefinitions.push(runtimeException('shadow', 'DS-A11Y-HIT', shadowA, 'target-size', '12x12 CSS px', scope));
  if (media === 'forced-colors') exceptionDefinitions.push(runtimeException('forced-hit', 'DS-A11Y-HIT', id('excepted'), 'target-size', '12x12 CSS px', scope));
  exceptionDefinitions.push(runtimeException('wrong-property', 'DS-AES-BOUNDARY', id('bad-edge'), 'border-left-color', 'rgb(0, 0, 0)', scope));
  exceptionDefinitions.push(runtimeException('wrong-value', 'DS-A11Y-HIT', id('bad'), 'target-size', '12.1x12 CSS px', scope));
  exceptionDefinitions.push(runtimeException('wrong-context', 'DS-A11Y-HIT', id('bad'), 'target-size', '12x12 CSS px', { fixture: specimen, media: media === 'regular' ? 'forced-colors' : 'regular' }));
  exceptionDefinitions.push(runtimeException('wrong-theme', 'DS-A11Y-HIT', id('bad'), 'target-size', '12x12 CSS px', { ...scope, theme: 'dark' }));
  const exceptions = loadAuditExceptions([...loadAuditExceptions(), ...exceptionDefinitions]);
  const excepted = await auditRenderedPage(page, { fixture: specimen, policy, exceptions });

  for (const [rule, property, goodId, badId] of cases) {
    expect(requireRecord(baseline, rule, id(goodId), property)).toMatchObject({ severity: 'info', classification: 'candidate', media });
    expect(requireRecord(bad, rule, id(badId), property)).toMatchObject({ severity: 'warning', classification: 'candidate', media });
    const hitSize = rule === 'DS-A11Y-HIT' && property === 'target-size';
    expect(requireRecord(excepted, rule, id(hitSize ? 'excepted' : badId), property).classification).toBe('intentional-exception');
  }
  expect(requireRecord(excepted, 'DS-A11Y-HIT', id('excepted'), 'target-size').exceptionId).toBe(media === 'regular' ? 'DOM-PILOT-HIT-001' : 'CALIBRATION-forced-hit');
  expect(requireRecord(excepted, 'DS-A11Y-HIT', id('bad'), 'target-size').exceptionId).toBeUndefined();
  expect(requireRecord(excepted, 'DS-A11Y-HIT', shadowA, 'target-size').exceptionId).toBe('CALIBRATION-shadow');
  expect(requireRecord(excepted, 'DS-A11Y-HIT', shadowB, 'target-size').exceptionId).toBeUndefined();
  expect(requireRecord(bad, 'DS-AES-BOUNDARY', id('bad-edge'), 'border-top-color').measurements).toEqual({ insideRatio: 21, outsideRatio: 1, weakestRatio: 1 });
  expect(requireRecord(bad, 'DS-AES-BOUNDARY', id('too-strong'), 'border-top-color')).toMatchObject({ severity: 'warning', measurements: { weakestRatio: 21 } });
  expect(requireRecord(baseline, 'DS-AES-BOUNDARY', id('good-edge'), 'border-top-color').measurements?.weakestRatio).toBeCloseTo(3.24, 1);
  expect(requireRecord(baseline, 'DS-AES-BOUNDARY', id('padding-clip'), 'border-top-color').measurements?.weakestRatio).toBeCloseTo(3.71, 1);
  expect(requireRecord(bad, 'DS-AES-BOUNDARY', id('image'), 'border-top-color')).toMatchObject({ classification: 'unverified' });
  expect(requireRecord(bad, 'DS-A11Y-CONTRAST', id('image'), 'color')).toMatchObject({ classification: 'unverified' });
  expect(requireRecord(bad, 'DS-AES-DISABLED', id('chroma'), 'background-color').measurements?.chroma).toBeCloseTo(0.25768, 4);
  expect(requireRecord(bad, 'DS-AES-DISABLED', id('wide-gamut'), 'background-color')).toMatchObject({ classification: 'unverified' });
  expect(bad.some((record) => record.rule === 'DS-AES-SELECTION' && record.selector === id('not-selected'))).toBe(false);
  const goodRecords = cases.map(([rule, property, goodId]) => requireRecord(baseline, rule, id(goodId), property));
  const badRecords = cases.map(([rule, property, , badId]) => requireRecord(bad, rule, id(badId), property));
  goodRecords.push(requireRecord(baseline, 'DS-AES-BOUNDARY', id('padding-clip'), 'border-top-color'));
  for (const [label, records] of [['good', goodRecords], ['bad', [...badRecords, ...bad.filter((record) => ['image', 'wide-gamut', 'too-strong'].some((target) => record.selector === id(target)))]], ['excepted', excepted]] as const) {
    await attachAuditReport(testInfo, `${specimen}-${label}`, records, {
      caseId: `DA-PILOT-SPECIMEN-${label.toUpperCase()}`, task: `Verify ${label} runtime mechanics.`, source: 'runtime-only',
      reset: 'Use the isolated authored specimens with injected CSS; no application or backend.',
      expected: 'Only the explicitly matched fixture, media, target, rule, property and value are excepted.'
    }, policy);
  }
  await testInfo.attach('mechanics-specimens.png', { body: await page.screenshot(), contentType: 'image/png' });
});

test('pilot — real Tab focus discriminates transparent and static paint, visible rings, and media-scoped exceptions', async ({ page }, testInfo) => {
  const fixture = 'forced-color-focus-probe';
  const media = testInfo.project.use.forcedColors === 'active' ? 'forced-colors' : 'regular';
  await page.setContent(`<!doctype html><html lang="en"><body>
    <button data-audit-id="focus-good">Outline</button><button data-audit-id="focus-transparent">Transparent</button>
    <button data-audit-id="focus-static">Static shadow</button><button data-audit-id="focus-shadow">Changed shadow</button>
    <button data-audit-id="focus-excepted">Exact exception</button><button data-audit-id="focus-forced">Media outline</button>
  </body></html>`);
  await page.addStyleTag({ content: `
    body { background: Canvas; color: CanvasText; }
    button { min-height: 44px; margin: 6px; outline: none; }
    [data-audit-id="focus-good"]:focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; }
    [data-audit-id="focus-static"], [data-audit-id="focus-shadow"], [data-audit-id="focus-transparent"], [data-audit-id="focus-excepted"] { forced-color-adjust: none; }
    [data-audit-id="focus-transparent"]:focus-visible, [data-audit-id="focus-excepted"]:focus-visible { outline: 2px solid transparent; box-shadow: 0 0 0 3px transparent; }
    [data-audit-id="focus-static"] { box-shadow: 0 0 0 3px black; }
    [data-audit-id="focus-shadow"]:focus-visible { box-shadow: 0 0 0 3px black; }
    @media (forced-colors: active) { [data-audit-id="focus-forced"]:focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; } }
  ` });
  const exceptions = loadAuditExceptions([
    runtimeException('focus-regular', 'DS-A11Y-FOCUS', id('focus-excepted'), 'focus-indicator', 'none', { fixture, media: 'regular' }),
    runtimeException('focus-forced', 'DS-A11Y-FOCUS', id('focus-excepted'), 'focus-indicator', 'none', { fixture, media: 'forced-colors' }),
    runtimeException('focus-wrong-value', 'DS-A11Y-FOCUS', id('focus-transparent'), 'focus-indicator', 'outline', { fixture, media }),
    runtimeException('focus-wrong-property', 'DS-A11Y-FOCUS', id('focus-static'), 'outline', 'none', { fixture, media })
  ]);
  const webkit = testInfo.project.use.browserName === 'webkit';
  const expected = [
    ['focus-good', 'outline', 'info'], ['focus-transparent', 'none', 'warning'], ['focus-static', 'none', 'warning'],
    // WebKit 27.2 reports no computed focus-shadow for this isolated CSS probe; retain it as a measured negative, not a product assertion.
    ['focus-shadow', media === 'regular' && !webkit ? 'box-shadow' : 'none', media === 'regular' && !webkit ? 'info' : 'warning'],
    ['focus-excepted', 'none', 'warning'], ['focus-forced', media === 'forced-colors' ? 'outline' : 'none', media === 'forced-colors' ? 'info' : 'warning']
  ];
  const records: AuditRecord[] = [];
  for (const [target, indicator, severity] of expected) {
    const record = await auditKeyboardFocus(page, { fixture, exceptions });
    expect(record).toMatchObject({ selector: id(target!), value: indicator, severity, media, measurements: { reached: true, focusVisible: true } });
    expect(record.exceptionId).toBe(target === 'focus-excepted' ? `CALIBRATION-focus-${media === 'regular' ? 'regular' : 'forced'}` : undefined);
    records.push(record);
  }
  const card = {
    caseId: 'DA-PILOT-SPECIMEN-FOCUS', task: 'Compare Tab-triggered outlines and shadows against transparent and unchanged paint.',
    reset: 'Start with focus outside the first button, then use real Tab transitions.', source: 'runtime-only' as const,
    expected: 'Only the real, discernible focus paint in the measured media context qualifies.'
  };
  await attachAuditReport(testInfo, `${specimen}-focus`, records, card);
  await attachAuditReport(testInfo, fixture, records.filter((record) => record.selector === id('focus-forced')), { ...card, caseId: 'DA-PILOT-FORCED-COLORS-FOCUS' });
  await testInfo.attach('forced-color-focus-probe.png', { body: await page.screenshot(), contentType: 'image/png' });
});

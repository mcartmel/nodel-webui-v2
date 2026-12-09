import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';

export type AuditRecord = {
  rule: string;
  severity: 'info' | 'warning';
  classification: 'candidate' | 'intentional-exception' | 'unverified';
  fixture: string;
  theme: 'light' | 'dark';
  media: 'regular' | 'forced-colors';
  selector: string;
  observed: string;
  expected: string;
  property: string;
  value: string;
  measurements?: Record<string, string | number | boolean>;
  exceptionId?: string;
  exceptionReason?: string;
  measurementClassification?: 'candidate' | 'unverified';
  note?: string;
};

type AuditOptions = { fixture: string; selectors?: string[]; exceptions?: AuditException[]; policy?: AuditPolicy };

export type AuditException = {
  id: string;
  rule: string;
  scope: { path?: string; fixture?: string; theme?: string; selector?: string; media?: AuditRecord['media'] };
  selector?: string;
  property: string;
  value: string;
  reason: string;
  owner: string;
  evidence: string;
  reviewDate: string;
  removalCondition: string;
};

type ExceptionSchemaModule = {
  validateAuditExceptions(exceptions: unknown): AuditException[];
  matchAuditException(finding: AuditRecord, exceptions: AuditException[]): AuditException | null;
};

const exceptionSchema = createRequire(resolve(process.cwd(), 'package.json'))('./scripts/design-audit/exception-schema.mjs') as ExceptionSchemaModule;

export type AuditPolicy = { version: number; rules?: Record<string, { severity?: string; band?: Record<string, number> }> };

export type AuditCard = { caseId: string; task: string; reset: string; source: 'calibrated' | 'runtime-only'; expected: string };

export type DesignAuditProvenance = { runId: string; sourceCommit: string; provenancePath: string };

export function findDesignAuditProvenance(outputPath: string, repositoryRoot: string): DesignAuditProvenance {
  const root = resolve(repositoryRoot);
  const output = resolve(outputPath);
  const relativeOutput = relative(root, output);
  if (!relativeOutput || relativeOutput === '..' || relativeOutput.startsWith(`..${sep}`) || isAbsolute(relativeOutput)) {
    throw new Error('Design audit --output must be a new repository-local directory.');
  }
  for (let directory = output; directory !== root && directory.startsWith(root + sep); directory = dirname(directory)) {
    const candidate = resolve(directory, 'provenance.json');
    if (!existsSync(candidate)) continue;
    const provenance = JSON.parse(readFileSync(candidate, 'utf8')) as { schemaVersion?: number; runId?: string; sourceCommit?: string };
    const relativeRunPath = relative(root, directory).split(sep).join('/');
    if (provenance.schemaVersion !== 1 || !provenance.runId || !provenance.sourceCommit
      || relativeRunPath !== `build/design-audit/${provenance.runId}`) {
      throw new Error(`Invalid design audit run provenance: ${candidate}`);
    }
    return { runId: provenance.runId, sourceCommit: provenance.sourceCommit, provenancePath: candidate };
  }
  throw new Error(`No build/design-audit/<run-id>/provenance.json found for output path ${output}`);
}

export function loadAuditPolicy(): AuditPolicy {
  const policy = JSON.parse(readFileSync(resolve(process.cwd(), 'design-audit/policy.json'), 'utf8')) as AuditPolicy;
  if (policy.version !== 1 || !policy.rules) throw new Error('Unsupported or incomplete design-audit policy');
  return policy;
}

export function loadAuditExceptions(exceptions?: unknown): AuditException[] {
  const validated = exceptionSchema.validateAuditExceptions(exceptions ?? JSON.parse(readFileSync(resolve(process.cwd(), 'design-audit/exceptions.json'), 'utf8')));
  for (const { id, scope } of validated) {
    if (scope.media !== undefined && (scope.path || !['regular', 'forced-colors'].includes(scope.media))) {
      throw new Error(`Invalid runtime media scope for design-audit exception ${id}`);
    }
  }
  return validated;
}

function applyExceptions(records: AuditRecord[], exceptions: AuditException[]) {
  const byMedia = (media: AuditRecord['media']) => exceptions.filter(({ scope }) => (scope.media ?? 'regular') === media);
  const eligible = { regular: byMedia('regular'), 'forced-colors': byMedia('forced-colors') };
  return records.map((record) => {
    const matches = eligible[record.media].filter((exception) => exceptionSchema.matchAuditException(record, [exception]));
    if (matches.length > 1) throw new Error(`Ambiguous runtime exceptions for ${record.fixture} ${record.selector} ${record.rule} ${record.property}`);
    const match = matches[0];
    return match ? {
      ...record, classification: 'intentional-exception' as const, measurementClassification: record.classification as 'candidate' | 'unverified',
      exceptionId: match.id, exceptionReason: match.reason
    } : record;
  });
}

type BrowserOptions = {
  fixture: string;
  selectors: string[];
  bands: Record<string, Record<string, number>>;
  mode: 'collect' | 'focus' | 'before-focus';
  previousPaint?: Record<string, { outline: string; shadow: string }>;
};

// Self-contained for Playwright serialization: no module or Node references in the browser.
function collectInBrowser({ fixture, selectors, bands, mode, previousPaint }: BrowserOptions) {
  const theme = document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const media = matchMedia('(forced-colors: active)').matches ? 'forced-colors' : 'regular';
  const context = { theme, media } as const;
  const records: AuditRecord[] = [];
  const paint: NonNullable<BrowserOptions['previousPaint']> = {};
  const interactive = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="option"], [role="tab"], [role="switch"], [role="slider"], summary';
  const headings = 'summary, h1, h2, h3, h4, h5, h6, [role="heading"], [data-audit-section-header]';
  const selected = '[aria-current]:not([aria-current="false"]):not([aria-current=""]), [aria-selected="true"], [aria-pressed="true"]';
  const disabled = ':disabled, [aria-disabled="true"]';
  const groupSelector = '[data-task-group], [role="group"], fieldset';
  const query = (root: Document | ShadowRoot, selector: string): Element[] => [
    ...root.querySelectorAll(selector),
    ...[...root.querySelectorAll('*')].flatMap((element) => element.shadowRoot ? query(element.shadowRoot, selector) : [])
  ];
  const parent = (element: Element): Element | null => {
    if (element.assignedSlot) return element.assignedSlot;
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const ancestors = (element: Element | null) => {
    const result: Element[] = [];
    for (let node = element; node; node = parent(node)) result.push(node);
    return result;
  };
  const identity = (element: Element): string => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const segments: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      const auditId = node.getAttribute('data-audit-id');
      const anchor = auditId ? `[data-audit-id="${CSS.escape(auditId)}"]` : node.id ? `#${CSS.escape(node.id)}` : null;
      if (anchor && root.querySelectorAll(anchor).length === 1) {
        segments.unshift(anchor);
        break;
      }
      const siblings = [...(node.parentElement ?? root).children].filter((child) => child.localName === node!.localName);
      segments.unshift(`${CSS.escape(node.localName)}:nth-of-type(${siblings.indexOf(node) + 1})`);
    }
    return `${root instanceof ShadowRoot ? `${identity(root.host)} >> ` : ''}${segments.join(' > ')}`;
  };
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === 'visible'
      && (element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true);
  };
  const rgb = (value: string) => {
    const match = /^rgba?\(([^)]+)\)$/.exec(value);
    if (value === 'transparent') return { channels: [0, 0, 0], alpha: 0 };
    if (!match) return null;
    const parts = match[1]!.trim().split(/[\s,/]+/);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const channels = parts.slice(0, 3).map((part) => part.endsWith('%') ? Number.parseFloat(part) * 2.55 : Number(part));
    const alphaPart = parts[3] ?? '1';
    const alpha = alphaPart.endsWith('%') ? Number.parseFloat(alphaPart) / 100 : Number(alphaPart);
    return [...channels, alpha].every(Number.isFinite) ? { channels, alpha } : null;
  };
  const compose = (front: NonNullable<ReturnType<typeof rgb>>, back: number[]) => front.channels.map((channel, index) => channel * front.alpha + back[index]! * (1 - front.alpha));
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (channels: number[]) => 0.2126 * linear(channels[0]!) + 0.7152 * linear(channels[1]!) + 0.0722 * linear(channels[2]!);
  const contrast = (foreground: number[], background: number[]) => {
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const chroma = (channels: number[]) => {
    // CSS Color 4: linear sRGB → LMS cube roots → OKLab a/b → OKLCH C.
    const [r, g, b] = channels.map(linear) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return Math.hypot(1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);
  };
  const shadows = (value: string) => value === 'none' ? [] : value.split(/,(?![^()]*\))/).map((layer) => {
    const token = layer.match(/[\w-]+\([^)]*\)/)?.[0];
    const color = token ? rgb(token) : null;
    const lengths = (token ? layer.replace(token, '') : layer).match(/-?(?:\d*\.)?\d+px/g)?.map(Number.parseFloat) ?? [];
    return { color, hasExtent: lengths.some((length) => length !== 0), inset: /\binset\b/.test(layer) };
  });
  const outline = (style: CSSStyleDeclaration) => `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}; offset=${style.outlineOffset}`;
  const accentToken = getComputedStyle(document.documentElement).getPropertyValue('--nodel-accent-fill').trim();
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;background-color:Canvas';
  document.body.append(probe);
  const canvas = rgb(getComputedStyle(probe).backgroundColor);
  probe.style.forcedColorAdjust = 'none';
  probe.style.backgroundColor = 'transparent';
  probe.style.backgroundColor = /^(?:\d+(?:\.\d+)?\s+){2}\d+(?:\.\d+)?$/.test(accentToken) ? `rgb(${accentToken})` : accentToken;
  const accent = rgb(getComputedStyle(probe).backgroundColor);
  probe.remove();
  const surface = (element: Element | null) => {
    let channels = canvas?.channels ?? [255, 255, 255];
    const unsupported = canvas?.alpha === 1 ? [] : ['Canvas color'];
    for (const node of ancestors(element).reverse()) {
      const style = getComputedStyle(node);
      const layer = rgb(style.backgroundColor);
      if (!layer) unsupported.push('non-sRGB background');
      else channels = compose(layer, channels);
      if (style.backgroundImage !== 'none') unsupported.push('background image');
      if (style.opacity !== '1') unsupported.push('group opacity');
      if (style.filter !== 'none' || style.backdropFilter !== 'none') unsupported.push('filter');
      if (style.mixBlendMode !== 'normal') unsupported.push('blend mode');
      if (style.clipPath !== 'none' || (style.maskImage && style.maskImage !== 'none')) unsupported.push('clip/mask');
    }
    return { channels, unsupported: [...new Set(unsupported)] };
  };
  const record = (rule: string, element: Element, property: string, value: string, observed: string, expected: string,
    warning: boolean, details?: { measurements?: AuditRecord['measurements']; note?: string; unsupported?: string[] }) => {
    const unsupported = details?.unsupported?.filter(Boolean) ?? [];
    records.push({ rule, fixture, ...context, selector: identity(element), property, value, observed, expected,
      severity: warning || unsupported.length ? 'warning' : 'info', classification: unsupported.length ? 'unverified' : 'candidate',
      ...(details?.measurements && { measurements: details.measurements }),
      ...((unsupported.length || details?.note) && { note: [unsupported.length ? `Unverified: ${[...new Set(unsupported)].join(', ')}.` : '', details?.note].filter(Boolean).join(' ') }) });
  };
  const targets = query(document, selectors.length ? selectors.join(',') : `${interactive}, ${headings}, ${selected}`);

  if (mode === 'before-focus') {
    for (const element of query(document, `${interactive}, [tabindex], [contenteditable], iframe, audio[controls], video[controls]`)) {
      if (!visible(element)) continue;
      const style = getComputedStyle(element);
      paint[identity(element)] = { outline: outline(style), shadow: style.boxShadow };
    }
    return { records, paint, context };
  }
  if (mode === 'focus') {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const element = active ?? document.body;
    const reached = Boolean(active && active !== document.body && active !== document.documentElement);
    const style = getComputedStyle(element);
    const baseline = previousPaint?.[identity(element)];
    const focusVisible = element.matches(':focus-visible');
    const outlineColor = rgb(style.outlineColor);
    const outlineExpected = !['none', 'hidden'].includes(style.outlineStyle) && Number.parseFloat(style.outlineWidth) > 0;
    const outside = surface(parent(element));
    const inside = surface(element);
    const hasContrast = (color: NonNullable<ReturnType<typeof rgb>>, backdrop: number[]) => color.alpha > 0 && contrast(compose(color, backdrop), backdrop) > 1.01;
    const outlineChanged = !baseline || outline(style) !== baseline.outline;
    const shadowChanged = !baseline || style.boxShadow !== baseline.shadow;
    const outlinePaint = outlineChanged && outlineExpected && outlineColor && hasContrast(outlineColor,
      Number.parseFloat(style.outlineOffset) < 0 ? inside.channels : outside.channels);
    const shadowLayers = shadows(style.boxShadow);
    const shadowPaint = media === 'regular' && shadowChanged && shadowLayers.some((layer) =>
      layer.hasExtent && layer.color && hasContrast(layer.color, layer.inset ? inside.channels : outside.channels));
    const indicator = reached && visible(element) && (outlinePaint || shadowPaint) ? (outlinePaint ? 'outline' : 'box-shadow') : 'none';
    const unsupported = reached ? [
      ...(!baseline ? ['pre-Tab paint unavailable'] : []),
      ...((outlineChanged && outlineExpected && outlineColor?.alpha !== 0) || shadowPaint ? [...inside.unsupported, ...outside.unsupported] : []),
      ...(outlineChanged && outlineExpected && !outlineColor ? ['non-sRGB outline'] : []),
      ...(media === 'regular' && shadowChanged && shadowLayers.some((layer) => layer.hasExtent && !layer.color) ? ['unsupported shadow color'] : [])
    ] : ['Tab did not reach an element'];
    record('DS-A11Y-FOCUS', element, 'focus-indicator', indicator,
      `Tab target=${reached}; :focus-visible=${focusVisible}; outline=${outline(style)}; box-shadow=${style.boxShadow}; indicator=${indicator}`,
      media === 'forced-colors' ? 'keyboard focus adds a discernible outline in forced colors' : 'keyboard focus adds a discernible outline or shadow', indicator === 'none',
      { unsupported, measurements: { reached, focusVisible, indicator }, note: 'Computed paint change on the first/next real Tab target only. Clipping, visibility of pixels, contrast sufficiency and indicators implemented through other properties require review.' });
    return { records, paint, context };
  }

  const textRuns = (element: Element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const containers = new Set<Element>();
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const container = node.parentElement;
      if (!node.textContent?.trim() || !container) continue;
      const style = getComputedStyle(container);
      if (style.visibility !== 'visible' || Number.parseFloat(style.fontSize) === 0 || (style.clip !== 'auto' && style.position === 'absolute')) continue;
      if (ancestors(container).some((ancestor) => getComputedStyle(ancestor).opacity === '0')) continue;
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0)) containers.add(container);
    }
    return containers;
  };
  const visibleBorder = (style: CSSStyleDeclaration, side: string) => {
    const property = `border-${side}-color`;
    const value = style.getPropertyValue(property);
    return Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0
      && !['none', 'hidden'].includes(style.getPropertyValue(`border-${side}-style`)) && rgb(value)?.alpha !== 0;
  };
  const sides = ['top', 'right', 'bottom', 'left'];
  const colorEquals = (a: ReturnType<typeof rgb>, b: ReturnType<typeof rgb>) => Boolean(a && b && a.alpha === b.alpha && a.channels.every((channel, i) => channel === b.channels[i]));
  const checkedText = new Set<Element>();
  for (const element of targets) {
    if (!visible(element)) continue;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (element.matches(interactive)) {
      const { x, y, width, height } = rect;
      const inViewport = x >= 0 && y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      const viewportValue = `${x},${y},${width},${height} CSS px in ${innerWidth}x${innerHeight} CSS px viewport`;
      record('DS-A11Y-GEOMETRY', element, 'viewport-rect', viewportValue, viewportValue, 'interactive rectangle fits the current viewport', !inViewport,
        { measurements: { inViewport }, note: 'Current scroll position only; scrollable content is not itself a clipping failure.' });
      record('DS-A11Y-HIT', element, 'target-size', `${width}x${height} CSS px`, `${width.toFixed(2)}×${height.toFixed(2)} CSS px`,
        '24×24 CSS px AA size benchmark; 44×44 preferred touch', Math.min(width, height) < 24,
        { note: 'Bounds only; WCAG spacing/target exceptions and associated labels require a separate check.' });
      const centerX = x + width / 2, centerY = y + height / 2;
      let hit = document.elementFromPoint(centerX, centerY);
      let unsupportedShadow = false;
      while (hit?.shadowRoot) {
        const root = hit.shadowRoot as ShadowRoot & { elementFromPoint?: (pointX: number, pointY: number) => Element | null };
        const next = root.elementFromPoint?.(centerX, centerY);
        if (!root.elementFromPoint) unsupportedShadow = true;
        if (!next || next === hit) break;
        hit = next;
      }
      const centerHit = Boolean(hit && ancestors(hit).includes(element));
      record('DS-A11Y-HIT', element, 'center-hit', String(centerHit), `pointer center reaches control=${centerHit}`, 'pointer center targets the actual control', !centerHit,
        { unsupported: [!hit ? 'center unavailable at current scroll position' : '', unsupportedShadow ? 'shadow hit testing unsupported' : ''], note: 'Single-point hit test; not a measurement of the entire interactive region.' });
    }
    const inside = surface(element);
    const outside = surface(parent(element));
    const fill = rgb(style.backgroundColor);
    if (element.matches('button, [role="button"]') && element.matches(disabled)) {
      const max = bands['DS-AES-DISABLED']?.neutralChromaMax ?? 0.02;
      const issues = [...inside.unsupported, ...(!fill ? ['unsupported disabled fill color'] : [])];
      const value = issues.length ? undefined : chroma(inside.channels);
      record('DS-AES-DISABLED', element, 'background-color', style.backgroundColor, value === undefined ? 'disabled fill chroma unverified' : `composited disabled fill OKLCH C=${value.toFixed(5)}`,
        `OKLCH chroma ≤ ${max}`, value !== undefined && value > max,
        { unsupported: issues, ...(value !== undefined && { measurements: { chroma: value } }), note: 'Measures the solid fill/backdrop, not text, icons or image pixels.' });
    }
    if (element.matches(selected)) {
      const usesPrimary = colorEquals(fill, accent);
      const unsupported = [!accent?.alpha ? 'accent fill unresolved' : '', !fill ? 'non-sRGB fill' : '',
        style.backgroundImage !== 'none' ? 'background image' : '', media === 'forced-colors' && style.forcedColorAdjust !== 'none' ? 'UA forced palette may replace the normal fill' : ''].filter(Boolean);
      record('DS-AES-SELECTION', element, 'background-color', style.backgroundColor, `selected fill=${style.backgroundColor}; accent token=${accentToken || 'unresolved'}`,
        'selected state does not use the solid primary-action fill', usesPrimary, { unsupported, ...(!unsupported.length && { measurements: { usesPrimary } }) });
    }
    const text = textRuns(element);
    if (element.matches(headings)) {
      const label = text.size > 0 ? 'present' : 'missing';
      record('DS-AES-LABEL', element, 'visible-text', label, `visible DOM text=${label}`, 'visible non-empty section label', label === 'missing',
        { note: 'Measures laid-out DOM text, not aria-label or generated content. Complex visual clipping and slotted labels require review.' });
    }
    for (const container of text) {
      if (checkedText.has(container)) continue;
      checkedText.add(container);
      const value = getComputedStyle(container).color;
      const foreground = rgb(value);
      const backdrop = surface(container);
      const issues = [...backdrop.unsupported, ...(!foreground ? ['non-sRGB text color'] : [])];
      const ratio = foreground && !issues.length ? contrast(compose(foreground, backdrop.channels), backdrop.channels) : undefined;
      record('DS-A11Y-CONTRAST', container, 'color', value, ratio === undefined ? `text contrast unverified (${value})` : `${ratio.toFixed(2)}:1 after solid-alpha composition`,
        '4.5:1 normal-text benchmark', ratio !== undefined && ratio < 4.5,
        { unsupported: issues, ...(ratio !== undefined && { measurements: { ratio } }), note: 'Computed solid text/backdrop only; large-text, disabled and other applicability exceptions require review.' });
    }
    const bordered = ancestors(parent(element)).filter((ancestor) => ancestor !== document.body && ancestor !== document.documentElement)
      .map((ancestor) => getComputedStyle(ancestor)).filter((candidate) => sides.some((side) => visibleBorder(candidate, side)));
    const nestingMax = bands['DS-AES-NESTING']?.maxVisibleBorderAncestors ?? 2;
    record('DS-AES-NESTING', element, 'bordered-ancestors', String(bordered.length), `${bordered.length} bordered ancestors`, `no more than ${nestingMax} bordered ancestors`, bordered.length > nestingMax,
      { note: 'Computed nontransparent borders along the composed parent chain; visual prominence is not measured.' });
    for (const side of sides) {
      if (!visibleBorder(style, side)) continue;
      const property = `border-${side}-color`;
      const value = style.getPropertyValue(property);
      const boundary = rgb(value);
      const issues = [...inside.unsupported, ...outside.unsupported, ...(!boundary ? ['non-sRGB border color'] : []),
        ...(style.borderImageSource !== 'none' ? ['border image'] : []),
        ...(!['border-box', 'padding-box'].includes(style.backgroundClip) ? [`background-clip=${style.backgroundClip}`] : [])];
      const { min = 3, max = 3.8 } = bands['DS-AES-BOUNDARY'] ?? {};
      const painted = boundary && !issues.length ? compose(boundary, style.backgroundClip === 'border-box' ? inside.channels : outside.channels) : null;
      const innerRatio = painted ? contrast(painted, inside.channels) : null;
      const outerRatio = painted ? contrast(painted, outside.channels) : null;
      const weakest = innerRatio !== null && outerRatio !== null ? Math.min(innerRatio, outerRatio) : null;
      record('DS-AES-BOUNDARY', element, property, value,
        weakest === null ? `${side} border contrast unverified (${value})` : `${side} border inside=${innerRatio!.toFixed(2)}:1; outside=${outerRatio!.toFixed(2)}:1; weakest=${weakest.toFixed(2)}:1`,
        `${min}–${max}:1 proposed band at weakest adjacent solid surface`, weakest !== null && (weakest < min || weakest > max),
        { unsupported: issues, ...(weakest !== null && { measurements: { insideRatio: innerRatio!, outsideRatio: outerRatio!, weakestRatio: weakest } }),
          note: 'Side-specific solid compositing over the element/ancestor stack; adjacent siblings, overlays and pixel antialiasing are not sampled.' });
    }
  }

  const buttons = query(document, 'button, [role="button"]');
  for (const group of query(document, groupSelector).filter(visible)) {
    const actions = buttons.filter((button) => ancestors(parent(button)).find((node) => node.matches(groupSelector)) === group && visible(button) && !button.matches(disabled));
    const count = actions.filter((button) => colorEquals(rgb(getComputedStyle(button).backgroundColor), accent)).length;
    const max = bands['DS-AES-EMPHASIS']?.maxSolidPrimaryPerTaskGroup ?? 1;
    const issues = actions.length ? [
      !accent?.alpha ? 'accent fill unresolved' : '',
      actions.some((button) => { const style = getComputedStyle(button); return !rgb(style.backgroundColor) || style.backgroundImage !== 'none'; }) ? 'unsupported action fill' : '',
      media === 'forced-colors' && actions.some((button) => getComputedStyle(button).forcedColorAdjust !== 'none') ? 'UA forced palette may replace normal fills' : ''
    ] : [];
    record('DS-AES-EMPHASIS', group, 'solid-primary-count', String(count), `${count} enabled actions with computed solid accent fill`, `at most ${max} solid primary action per group`, count > max,
      { unsupported: issues, note: 'Matches the accent fill in recognized groups; does not infer prominence or classify solid danger contexts.' });
  }
  const elevated = query(document, '*').filter(visible).flatMap((element) => {
    const style = getComputedStyle(element);
    const layers = shadows(style.boxShadow);
    const elevation = layers.some((layer) => layer.hasExtent && !layer.inset && Boolean(layer.color?.alpha)) || ['fixed', 'absolute'].includes(style.position);
    const unsupported = !elevation && layers.some((layer) => layer.hasExtent && !layer.inset && !layer.color);
    return elevation || unsupported ? [{ element, radius: style.borderRadius, unsupported }] : [];
  });
  const radiusCount = new Set(elevated.filter((entry) => !entry.unsupported).map((entry) => entry.radius)).size;
  const maxRadii = bands['DS-AES-RADIUS']?.elevatedSurfaceRadiusCount ?? 1;
  for (const { element, radius, unsupported } of elevated) {
    record('DS-AES-RADIUS', element, 'border-radius', radius, `${radius}; ${radiusCount} distinct measured elevated-surface radii on page`,
      `at most ${maxRadii} shared radius role(s)`, radiusCount > maxRadii,
      { unsupported: unsupported ? ['unsupported shadow color'] : [], note: 'Nontransparent outer shadow or fixed/absolute position is an elevation proxy. Review distinct legitimate surface roles.' });
  }
  return { records, paint, context };
}

function browserOptions(options: AuditOptions) {
  return { fixture: options.fixture, selectors: options.selectors ?? [],
    bands: Object.fromEntries(Object.entries(options.policy?.rules ?? {}).map(([rule, config]) => [rule, config.band ?? {}])) };
}

export async function auditRenderedPage(page: Page, options: AuditOptions): Promise<AuditRecord[]> {
  const { records } = await page.evaluate(collectInBrowser, { ...browserOptions(options), mode: 'collect' as const });
  return applyExceptions(records, options.exceptions ?? []);
}

export async function auditKeyboardFocus(page: Page, options: AuditOptions): Promise<AuditRecord> {
  const input = browserOptions(options);
  const { paint } = await page.evaluate(collectInBrowser, { ...input, mode: 'before-focus' as const });
  await page.keyboard.press('Tab');
  const { records } = await page.evaluate(collectInBrowser, { ...input, mode: 'focus' as const, previousPaint: paint });
  return applyExceptions(records, options.exceptions ?? [])[0]!;
}

function sourceEvidence(card: AuditCard, fixture: string, provenance: DesignAuditProvenance, policy: AuditPolicy) {
  if (card.source === 'runtime-only') return { status: 'not-applicable', reason: 'In-memory runtime calibration specimen, not production source.' };
  // Only CLI arguments cross the pinned Docker wrapper; both independent collectors write to the frozen run root.
  const path = resolve(dirname(provenance.provenancePath), 'source-calibrated/source-audit.json');
  const bytes = readFileSync(path);
  const source = JSON.parse(bytes.toString('utf8')) as {
    schemaVersion: number; sourceRevision: string; policyVersion: number;
    specimens?: Record<string, { status: string; checks: unknown[]; findings: unknown[] }>;
  };
  const specimen = source.specimens?.[fixture];
  if (source.schemaVersion !== 1 || source.sourceRevision !== provenance.sourceCommit || source.policyVersion !== policy.version || !specimen?.checks.length) {
    throw new Error(`Source evidence schema, revision, policy or specimen mismatch: ${path} (${fixture})`);
  }
  return { path: relative(process.cwd(), path), sha256: createHash('sha256').update(bytes).digest('hex'),
    pointer: `/specimens/${fixture}`, ...specimen, scope: 'Source-side checks only; not winning computed CSS declarations.' };
}

export async function attachAuditReport(testInfo: TestInfo, fixture: string, records: readonly AuditRecord[], card: AuditCard, policy = loadAuditPolicy()) {
  const metadata = testInfo.config.metadata as { designAudit?: DesignAuditProvenance };
  const provenance = metadata.designAudit;
  if (!provenance) throw new Error('Missing design audit run provenance in Playwright config metadata.');
  const source = sourceEvidence(card, fixture, provenance, policy);
  const context = [...new Map(records.map(({ theme, media }) => [`${theme}/${media}`, { theme, media }])).values()];
  const report = {
    schemaVersion: 1, sourceRevision: provenance.sourceCommit, runId: provenance.runId,
    provenancePath: relative(process.cwd(), provenance.provenancePath), policyVersion: policy.version, fixture, card,
    project: testInfo.project.name, theme: context.length === 1 ? context[0]?.theme : 'multiple', context, source, records
  };
  await testInfo.attach(`design-audit-${fixture.replace(/[^a-z0-9]+/gi, '-')}`, {
    body: Buffer.from(`${JSON.stringify(report, null, 2)}\n`), contentType: 'application/json'
  });
  await testInfo.attach(`pilot-card-${card.caseId}`, {
    body: Buffer.from(`${JSON.stringify({ ...card, source, fixture, project: testInfo.project.name, context, runId: provenance.runId, sourceCommit: provenance.sourceCommit }, null, 2)}\n`),
    contentType: 'application/json'
  });
  for (const record of records) {
    testInfo.annotations.push({ type: record.classification, description: `${record.rule} ${record.selector} [${record.theme}/${record.media}]: ${record.observed} (expected ${record.expected})` });
  }
}

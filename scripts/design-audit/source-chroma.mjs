// Design §3.1: named channel colors plus the complete-color roles derived from them.
// Keep editor syntax/chart colors and arbitrary authored component overrides out of this vocabulary.
const neutralRole = /^(?:bg|fg|surface(?:-raised)?|muted|border|backdrop|neutral|divider|status-(?:off|track-(?:background|border))|(?:body|card|panel|popover|toolbar|control|subtle)-(?:background|border|color)|subtle-hover-background|on-(?:accent|info|success|warning|danger))$/;
const semanticRole = /^(?:(?:accent|info|success|warning|danger)(?:-(?:fill|bg|border))?|focus|control-(?:hover|active)-(?:background|border))$/;
const darkSelector = /\[(?:data-theme|theme)\s*=\s*(?:['"]dark['"]|dark)\s*\]/;
const lightSelector = /\[(?:data-theme|theme)\s*=\s*(?:['"]light['"]|light)\s*\]/;
const num = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const angle = new RegExp(`^(${num})(deg|turn|rad|grad)?$`, 'i');

function degrees(value) {
  const match = angle.exec(value);
  if (!match) return NaN;
  const hue = Number(match[1]) * ({ turn: 360, rad: 180 / Math.PI, grad: 0.9 }[match[2]?.toLowerCase()] ?? 1);
  return ((hue % 360) + 360) % 360;
}

function rgbToOklch([r, g, b]) {
  const [R, G, B] = [r, g, b].map((channel) => { const v = channel / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360 };
}

function parseColor(value) {
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
  if (hex) {
    const rgb = hex.length <= 4 ? [...hex.slice(0, 3)].map((v) => v + v) : hex.slice(0, 6).match(/../g);
    return rgbToOklch(rgb.map((v) => parseInt(v, 16)));
  }
  const fn = /^(rgb|rgba|hsl|hsla|oklch)\(\s*([^()]*)\)$/i.exec(value);
  const parts = (fn?.[2] ?? value).split('/')[0].trim().split(/[\s,]+/);
  if (fn && parts.length === 4 && /^(?:rgb|hsl)a?$/i.test(fn[1])) parts.pop();
  if (parts.length !== 3) return null;
  const scalar = (field, scale) => new RegExp(`^${num}%?$`).test(field) ? (field.endsWith('%') ? Number(field.slice(0, -1)) * scale / 100 : Number(field)) : NaN;
  const kind = fn?.[1].toLowerCase() ?? 'rgb';
  if (kind === 'oklch') {
    const l = scalar(parts[0], 1);
    const c = scalar(parts[1], 0.4);
    const h = parts[2] === 'none' && c === 0 ? 0 : degrees(parts[2]);
    return [l, c, h].every(Number.isFinite) ? { l, c, h } : null;
  }
  if (kind.startsWith('hsl')) {
    const h = degrees(parts[0]);
    const s = scalar(parts[1], 1);
    const l = scalar(parts[2], 1);
    if (![h, s, l].every(Number.isFinite) || !parts[1].endsWith('%') || !parts[2].endsWith('%')) return null;
    const a = s * Math.min(l, 1 - l);
    return rgbToOklch([0, 8, 4].map((n) => {
      const k = (n + h / 30) % 12;
      return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
    }));
  }
  const channels = parts.map((part) => scalar(part, 255));
  return channels.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255) ? rgbToOklch(channels) : null;
}

function resolveLiteral(value, lookup, visited) {
  // Deliberately resolve only same-source theme aliases and RGB channel wrappers.
  // Never approximate a color-mix(), a computed property, or the composited alpha result.
  const substituted = value.replace(/var\(\s*(--nodel-[\w-]+)\s*\)/g, (ref, property) => {
    if (visited.has(property)) return ref;
    const token = lookup(property);
    return token == null ? ref : resolveLiteral(token, lookup, new Set([...visited, property]));
  });
  return substituted;
}

export function auditChroma(declarations, policy) {
  const findings = [];
  const chromaBand = policy.rules?.['DS-AES-CHROMA']?.band ?? {};
  const max = chromaBand.max ?? policy.bands.chroma.max;
  const neutralMax = policy.rules?.['DS-AES-NEUTRAL']?.band?.chromaMax ?? policy.bands.neutralChromaMax;
  const warningHue = chromaBand.warningHue ?? { min: 60, max: 80 }; // Design §3.3 proposal; report-only.
  const additionalNeutral = policy.bands.neutralTokenPattern ? new RegExp(policy.bands.neutralTokenPattern) : null;
  const palettes = { light: new Map(), dark: new Map() };
  const perRule = new Map();
  for (const { decl, base } of declarations) {
    if (!base.property.startsWith('--nodel-')) continue;
    const theme = darkSelector.test(base.selector) ? 'dark' : lightSelector.test(base.selector) || base.selector.trim() === ':root' ? 'light' : null;
    if (!perRule.has(decl.parent)) perRule.set(decl.parent, new Map());
    perRule.get(decl.parent).set(base.property, base.value);
    if (theme && base.conditions.length === 0) palettes[theme].set(base.property, base);
  }
  const measuredPalettes = { light: new Map(), dark: new Map() };
  for (const { decl, base } of declarations) {
    if (!base.property.startsWith('--nodel-')) continue;
    const role = base.property.slice('--nodel-'.length);
    const neutral = neutralRole.test(role) || additionalNeutral?.test(base.property);
    if (!neutral && !semanticRole.test(role)) continue;
    const theme = darkSelector.test(base.selector) ? 'dark' : 'light';
    const literal = resolveLiteral(base.value, (property) => perRule.get(decl.parent)?.get(property) ?? palettes[theme].get(property)?.value ?? palettes.light.get(property)?.value, new Set([base.property]));
    const measured = parseColor(literal);
    if (!measured) {
      for (const rule of neutral ? ['DS-AES-CHROMA', 'DS-AES-NEUTRAL'] : ['DS-AES-CHROMA']) findings.push({ ...base, rule, classification: 'unverified', expectedRole: 'statically resolvable semantic color', explanation: 'Semantic color cannot be resolved by the bounded source color parser; runtime assignments, fallback expressions and complex color functions are not measured.' });
      continue;
    }
    const { l, c, h } = measured;
    if (c > max) findings.push({ ...base, rule: 'DS-AES-CHROMA', value: `oklch(${l.toFixed(3)} ${c.toFixed(3)} ${h.toFixed(1)})`, expectedRole: `chroma <= ${max}`, explanation: 'Semantic color token exceeds the report-only OKLCH chroma ceiling.' });
    if (neutral && c > neutralMax) findings.push({ ...base, rule: 'DS-AES-NEUTRAL', value: `chroma ${c.toFixed(3)}`, expectedRole: `chroma <= ${neutralMax}`, explanation: 'Neutral semantic token exceeds the near-zero chroma band.' });
    if (role === 'warning-fill' && (c <= 0.00001 || h < warningHue.min || h > warningHue.max)) findings.push({ ...base, rule: 'DS-AES-CHROMA', value: `warning-fill hue ${c > 0.00001 ? `${h.toFixed(1)}deg` : 'undefined (achromatic)'}`, expectedRole: `${warningHue.min}–${warningHue.max}deg`, explanation: 'Warning fill does not fall within the proposed amber hue band; on-fill contrast is a separate rendered check.' });
    if (palettes[theme].get(base.property) === base) measuredPalettes[theme].set(base.property, { base, c });
  }
  for (const theme of ['light', 'dark']) {
    for (const suffix of ['', '-fill']) {
      const danger = measuredPalettes[theme].get(`--nodel-danger${suffix}`);
      const accent = measuredPalettes[theme].get(`--nodel-accent${suffix}`) ?? measuredPalettes.light.get(`--nodel-accent${suffix}`);
      const ratio = accent?.c > 0.00001 ? danger?.c / accent.c : danger?.c > 0.00001 && accent ? Infinity : 0;
      if (danger && ratio > (chromaBand.dangerToAccentRatioMax ?? Infinity)) findings.push({ ...danger.base, rule: 'DS-AES-CHROMA', value: `danger/accent chroma ratio ${ratio.toFixed(3)}`, expectedRole: `<= ${chromaBand.dangerToAccentRatioMax}`, explanation: `Danger${suffix} semantic color chroma exceeds its corresponding accent-relative band in the ${theme} palette.` });
    }
  }
  for (const [property, dark] of measuredPalettes.dark) {
    const light = measuredPalettes.light.get(property);
    if (!light) continue;
    const delta = Math.abs(light.c - dark.c);
    if (delta > (chromaBand.crossThemeDeltaMax ?? Infinity)) findings.push({ ...dark.base, rule: 'DS-AES-CHROMA', value: `cross-theme chroma delta ${delta.toFixed(3)}`, expectedRole: `<= ${chromaBand.crossThemeDeltaMax}`, explanation: 'Semantic token chroma differs across light/dark themes beyond the report-only delta band.' });
  }
  return findings;
}

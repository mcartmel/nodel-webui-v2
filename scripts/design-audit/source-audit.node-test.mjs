import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { analyzeCss, analyzeCssWithTailwind, analyzeTemplateContent, runAudit, sourceRuleIds, summarize } from './source-audit.mjs';
import { matchAuditException, validateAuditExceptions } from './exception-schema.mjs';

const policy = {
  version: 1,
  rules: Object.fromEntries([
    'DS-TOKEN-01', 'DS-COLOR-01', 'DS-SPACE-01', 'DS-TYPE-01', 'DS-SHAPE-01',
    'DS-ELEVATION-01', 'DS-DENSITY-01', 'DS-STATE-01', 'DS-MEDIA-01', 'DS-SCOPE-01',
    'DS-AES-CHROMA', 'DS-AES-NEUTRAL', 'DS-AES-RAWCOLOR'
  ].map((rule) => [rule, { severity: 'info' }])),
  bands: { chroma: { max: 0.2 }, neutralChromaMax: 0.02, neutralTokenPattern: 'nodel-neutral' },
  source: { templateGlobs: [], densityHosts: ['nodel-console', 'nodel-actsig', 'nodel-log', 'nodel-params', 'nodel-bindings', 'nodel-editor'] }
};
policy.rules['DS-AES-CHROMA'].band = { max: 0.2, dangerToAccentRatioMax: 1.5, crossThemeDeltaMax: 0.08 };
policy.rules['DS-AES-NEUTRAL'].band = { chromaMax: 0.02 };
const sourceException = (rule, scope, property, value) => ({ id: `test-${rule}`, rule, scope, property, value, reason: 'Bounded fixture allowance', owner: 'design-audit', evidence: 'node test fixture', reviewDate: '2027-01-01', removalCondition: 'Remove when fixture is deleted' });
const run = (css, exceptions = [], file = 'src/test.css') => analyzeCss(css, { file, policy, exceptions }).findings;
const hasRule = (records, rule) => records.some((finding) => finding.rule === rule);

const cases = [
  ['DS-TOKEN-01', ':root { --nodel-fg: 12 34 56; } .probe { color: var(--nodel-fg); }', ':root { --nodel-fg: 12 34 56; } .probe { color: rgb(var(--nodel-fg)); }', '.probe', 'color'],
  ['DS-COLOR-01', '.probe { color: #123456; }', '.probe { color: rgb(var(--nodel-fg)); }', '.probe', 'color'],
  ['DS-SPACE-01', '.probe { padding: 7px; }', '.probe { padding: 0; }', '.probe', 'padding'],
  ['DS-TYPE-01', '.probe { font-size: 13px; }', '.probe { font-size: inherit; }', '.probe', 'font-size'],
  ['DS-SHAPE-01', '.probe { border-radius: 7px; }', '.probe { border-radius: var(--nodel-radius-control); }', '.probe', 'border-radius'],
  ['DS-ELEVATION-01', '.probe { box-shadow: 0 1px 2px #000; }', '.probe { box-shadow: none; }', '.probe', 'box-shadow'],
  ['DS-DENSITY-01', '.cm-editor { min-block-size: var(--nodel-admin-control-min-height); }', '.cm-editor { min-block-size: var(--nodel-editor-height); }', '.cm-editor', 'min-block-size'],
  ['DS-STATE-01', '.probe:not(:disabled):hover, .second:disabled:hover { color: red; }', '.probe:not(:disabled):hover, .second:not([aria-disabled="true"]):hover { color: red; }', '.second:disabled:hover', 'selector state'],
  ['DS-MEDIA-01', '@media (forced-colors: active) { .probe { forced-color-adjust: none; } }', '.probe { forced-color-adjust: auto; }', '.probe', 'forced-color-adjust'],
  ['DS-SCOPE-01', '.probe { color: red !important; }', '.probe { color: red; }', '.probe', 'color'],
  ['DS-AES-CHROMA', ':root { --nodel-info: oklch(0.7 0.21 180); }', ':root { --nodel-info: oklch(0.7 0.19 180); }', ':root', '--nodel-info'],
  ['DS-AES-NEUTRAL', ':root { --nodel-surface-raised: oklch(0.7 0.03 180); }', ':root { --nodel-surface-raised: oklch(0.7 0.01 180); }', ':root', '--nodel-surface-raised'],
  ['DS-AES-RAWCOLOR', '.probe { background-color: #123456; }', '.probe { background-color: var(--nodel-surface); }', '.probe', 'background-color']
];

void describe('source design audit rules', () => {
  void it('calibrates every source rule (rendered-only policy rules are not source passes)', () => {
    assert.deepEqual(cases.map(([rule]) => rule), sourceRuleIds);
  });

  for (const [rule, badCss, goodCss, selector, property] of cases) {
    void it(`${rule}: known bad, known good and bounded exception`, () => {
      const bad = run(badCss).filter((finding) => finding.rule === rule);
      assert.equal(bad.length, 1);
      assert.equal(bad[0].classification, 'existing');
      assert.equal(bad[0].selector, selector);
      assert.equal(bad[0].property, property);
      assert.equal(bad[0].path, 'src/test.css');
      assert.equal(bad[0].line, 1);
      assert.ok(!hasRule(run(goodCss), rule));
      const exception = sourceException(rule, { path: 'src/test.css', selector }, property, bad[0].value);
      validateAuditExceptions([exception]);
      const excepted = run(badCss, [exception]).find((finding) => finding.rule === rule);
      assert.equal(excepted?.classification, 'intentional-exception');
      assert.equal(excepted.exceptionId, exception.id);
      for (const nearMiss of [{ ...exception, value: `${exception.value}-other` }, { ...exception, scope: { ...exception.scope, selector: `${selector} .other` } }]) {
        assert.equal(run(badCss, [nearMiss]).find((finding) => finding.rule === rule)?.classification, 'existing');
      }
      assert.equal(run(badCss, [exception], 'src/other.css').find((finding) => finding.rule === rule)?.classification, 'existing');
    });
  }

  void it('analyzes expanded @apply declarations with their original selector and supports exceptions', async () => {
    const css = '.probe { @apply p-4 rounded-md bg-white; }';
    const report = await analyzeCssWithTailwind(css, { file: 'src/test.css', policy });
    assert.ok(report.findings.some((finding) => finding.rule === 'DS-SPACE-01' && finding.selector === '.probe' && finding.value === '1rem'));
    assert.ok(report.findings.some((finding) => finding.rule === 'DS-SHAPE-01' && finding.selector === '.probe' && finding.value === '0.375rem'));
    const rawColor = report.findings.find((finding) => finding.rule === 'DS-COLOR-01' && finding.property === 'background-color');
    assert.ok(rawColor, 'bg-white expands to a CSS color candidate');
    const exception = sourceException('DS-COLOR-01', { path: 'src/test.css', selector: '.probe' }, 'background-color', rawColor.value);
    validateAuditExceptions([exception]);
    const excepted = await analyzeCssWithTailwind(css, { file: 'src/test.css', policy, exceptions: [exception] });
    assert.equal(excepted.findings.find((finding) => finding.rule === 'DS-COLOR-01' && finding.property === 'background-color')?.classification, 'intentional-exception');
  });

  void it('expands the production import graph and keeps positive scopes deterministic', async () => {
    const report = await runAudit();
    assert.equal(report.analysis.tailwindApplyExpanded, true);
    assert.ok(report.analysis.applyCount > 0);
    assert.equal(report.analysis.applyRecords[0].expansion, 'expanded-in-memory');
    assert.equal(report.scope[0], 'src/styles.css');
    assert.ok(!report.scope.includes('artifacts/**'));
    assert.ok(report.analysis.templateFiles.every((file) => !file.includes('experiment') && !file.includes('topology') && !file.includes('/fixtures/')));
    assert.ok(!hasRule(report.findings, 'DS-DENSITY-01'));
    assert.equal(report.sourceChecks.filter(({ property, result }) => property === 'density-host-contract' && result === 'pass').length, 6);
    assert.equal(report.sourceChecks.filter(({ observed, result }) => observed === 'touch-last=true;touch-wins=true' && result === 'pass').length, 5);
    assert.equal(report.exceptionScopes.find(({ id }) => id === 'DOM-PILOT-HIT-001')?.status, 'not-evaluated-by-source');
    assert.ok(!report.findings.some(({ exceptionId }) => exceptionId === 'DOM-PILOT-HIT-001'));
    for (const id of ['node-list', 'config-bindings', 'authored-touch-panel']) {
      assert.ok(report.specimens[id].checks.every(({ result, path, line }) => result === 'pass' && path && line > 0), JSON.stringify(report.specimens[id].checks));
    }
    assert.equal(report.specimens['mechanics-specimens-excepted'].status, 'not-applicable');
  });

  void it('reports source custom-property channel-token misuse and permits an exact exception', () => {
    const css = ':root { --nodel-channel: 12 34 56; } .probe { color: var(--nodel-channel); }';
    const bad = run(css).find((finding) => finding.rule === 'DS-TOKEN-01' && finding.severity === 'error');
    assert.ok(bad);
    assert.ok(!hasRule(run(':root { --nodel-channel: 12 34 56; } .probe { color: rgb(var(--nodel-channel)); }'), 'DS-TOKEN-01'));
    const exception = sourceException('DS-TOKEN-01', { path: 'src/test.css', selector: '.probe' }, 'color', 'var(--nodel-channel)');
    assert.equal(run(css, [exception]).find((finding) => finding.rule === 'DS-TOKEN-01' && finding.severity === 'error')?.classification, 'intentional-exception');
  });

  void it('checks compact/touch values, all six hosts, precedence and CodeMirror negative scope', () => {
    const file = 'src/styles/40-core-administration.css';
    const badHosts = '.nodel-controls-compact { --nodel-admin-control-min-height: 2.25rem; }';
    assert.ok(run(badHosts, [], file).some((finding) => finding.property === 'density-host-scope'));
    const hosts = `:is(${policy.source.densityHosts.join(',')})`;
    const compact = `${hosts}.nodel-controls-compact { --nodel-admin-control-min-height: 2.25rem; }`;
    const touch = `${hosts}.nodel-controls-touch { --nodel-admin-control-min-height: 3.5rem; }`;
    assert.equal(run(`${compact} ${touch}`, [], file).length, 0, 'touch last wins even on the same source line');
    const reversed = `${touch} ${compact}`;
    const precedence = run(reversed, [], file).filter((finding) => finding.property === 'density-precedence-boundary');
    assert.equal(precedence.length, 6);
    assert.ok(precedence.every(({ value }) => value === 'touch-last=false;touch-wins=false'));
    const [record] = precedence;
    const exception = sourceException(record.rule, { path: file, selector: record.selector }, record.property, record.value);
    assert.equal(run(reversed, [exception], file).filter(({ classification }) => classification === 'intentional-exception').length, 1);
    assert.ok(run(`${compact} ${touch.replace('3.5rem', '4rem')}`, [], file).some(({ property }) => property === 'density-host-contract'));
    assert.ok(run(`${compact} ${touch.replace(',nodel-editor', '')}`, [], file).some(({ property, selector }) => property === 'density-host-contract' && selector === 'nodel-editor'));
    const editor = '.cm-editor { --nodel-admin-control-min-height: 3.5rem; }';
    assert.ok(hasRule(run(editor, [], 'src/styles/50-editor-third-party.css'), 'DS-DENSITY-01'));
    assert.ok(!hasRule(run('.host:not(.cm-editor) { height: var(--nodel-admin-control-min-height); }'), 'DS-DENSITY-01'));
  });

  void it('emits unverified findings for template interpolation and dynamic TypeScript className assignments', () => {
    const tsSource = "const view = { className: `bg-${tone}` }; this.className = makeClass(); const other = { className: 'bg-white' };";
    const tsFindings = analyzeTemplateContent(tsSource, 'src/views/panel.ts', policy);
    assert.ok(tsFindings.some((finding) => finding.classification === 'unverified' && finding.property === 'className interpolation'));
    assert.ok(tsFindings.some((finding) => finding.classification === 'existing' && finding.value === 'bg-white'));
    const htmlFindings = analyzeTemplateContent('<div class="bg-${theme}"></div>', 'src/view.html', policy);
    assert.ok(htmlFindings.some((finding) => finding.classification === 'unverified' && finding.value.includes('${theme}')));
  });

  void it('applies aesthetic chroma/neutral bands and exact exceptions', () => {
    const css = ':root { --nodel-neutral: #ff0000; }';
    const bad = run(css);
    assert.ok(hasRule(bad, 'DS-AES-CHROMA'));
    assert.ok(hasRule(bad, 'DS-AES-NEUTRAL'));
    assert.ok(!hasRule(run(':root { --nodel-neutral: #777777; }'), 'DS-AES-NEUTRAL'));
    const finding = bad.find((item) => item.rule === 'DS-AES-CHROMA');
    const exception = sourceException('DS-AES-CHROMA', { path: 'src/test.css', selector: ':root' }, '--nodel-neutral', finding.value);
    assert.equal(run(css, [exception]).find((item) => item.rule === 'DS-AES-CHROMA')?.classification, 'intentional-exception');
  });

  void it('applies the loaded policy ceiling to every documented channel and complete-color family', async () => {
    const actual = JSON.parse(await readFile(new URL('../../design-audit/policy.json', import.meta.url), 'utf8'));
    const max = actual.rules['DS-AES-CHROMA'].band.max;
    const roles = [
      'bg', 'fg', 'surface', 'surface-raised', 'muted', 'border', 'backdrop', 'focus', 'status-off', 'status-track-background', 'status-track-border',
      ...['accent', 'info', 'success', 'warning', 'danger'].flatMap((tone) => [tone, `${tone}-fill`, `on-${tone}`]),
      'danger-bg', 'danger-border', 'body-background', 'card-background', 'card-border', 'panel-background', 'panel-border', 'popover-background',
      'toolbar-background', 'toolbar-border', 'control-background', 'control-border', 'control-hover-background', 'control-active-background',
      'control-hover-border', 'control-active-border', 'subtle-background', 'subtle-hover-background', 'divider'
    ];
    for (const role of roles) {
      const property = `--nodel-${role}`;
      const probe = (value) => analyzeCss(`:root { ${property}: oklch(0.7 ${value} 70); }`, { policy: actual }).findings;
      assert.ok(probe(max + 0.01).some((finding) => finding.rule === 'DS-AES-CHROMA' && finding.property === property && finding.expectedRole === `chroma <= ${max}`), role);
      assert.ok(!hasRule(probe(max), 'DS-AES-CHROMA'), role);
    }
    assert.ok(!hasRule(run(':root { --nodel-editor-keyword: oklch(0.7 0.4 70); }'), 'DS-AES-CHROMA'));
  });

  void it('applies chroma deltas and danger/accent ratios per theme and measures the warning hue band', () => {
    const roles = 'accent-fill: oklch(0.7 0.10 250); --nodel-danger-fill: oklch(0.7 0.14 28); --nodel-warning-fill: oklch(0.7 0.10 70); --nodel-info: oklch(0.7 0.10 180); --nodel-surface-raised: #fff;';
    const css = `:root { --nodel-${roles} } :root[data-theme=dark] { --nodel-${roles} }`;
    assert.ok(!hasRule(run(css), 'DS-AES-CHROMA'));
    const mixed = `:root { --nodel-${roles} } :root[data-theme='dark'] { --nodel-${roles.replace('0.14 28', '0.17 28').replace('0.10 70', '0.10 50').replace('0.10 180', '0.19 180').replace('#fff', 'oklch(0.7 0.1 120)')} }`;
    const findings = run(mixed).filter((finding) => finding.rule === 'DS-AES-CHROMA');
    assert.ok(findings.some(({ property, value }) => property === '--nodel-danger-fill' && value === 'danger/accent chroma ratio 1.700'));
    assert.ok(findings.some(({ property, value }) => property === '--nodel-warning-fill' && value === 'warning-fill hue 50.0deg'));
    for (const property of ['--nodel-info', '--nodel-surface-raised']) {
      assert.ok(findings.some((finding) => finding.property === property && finding.value.includes('cross-theme chroma delta')));
    }
  });

  void it('resolves same-theme color references and marks unsupported color functions unverified', () => {
    const css = ':root { --nodel-surface: 120 120 120; --nodel-card-background: rgb(var(--nodel-surface)); --nodel-info: color-mix(in srgb, red, blue); } :root[data-theme="dark"] { --nodel-surface: 0 0 255; --nodel-card-background: var(--nodel-surface); }';
    const findings = run(css);
    assert.ok(findings.some(({ property, rule, value }) => property === '--nodel-card-background' && rule === 'DS-AES-CHROMA' && value.includes('cross-theme chroma delta')));
    assert.ok(findings.some(({ property, rule, classification }) => property === '--nodel-info' && rule === 'DS-AES-CHROMA' && classification === 'unverified'));
  });

  void it('reports raw color candidates in CSS and static template classes', () => {
    assert.ok(hasRule(run('.probe { background-color: #123456; }'), 'DS-AES-RAWCOLOR'));
    assert.ok(!hasRule(run('.probe { background-color: var(--nodel-surface); }'), 'DS-AES-RAWCOLOR'));
    const template = analyzeTemplateContent("const view = { className: 'bg-white text-nodel-fg' };", 'src/view.ts', policy);
    assert.ok(template.some((finding) => finding.rule === 'DS-AES-RAWCOLOR' && finding.value.includes('bg-white')));
  });

  void it('validates discriminated source/runtime exceptions and exact matching', () => {
    const source = sourceException('DS-COLOR-01', { path: 'src/styles/example.css', selector: '.probe' }, 'color', '#fff');
    const runtime = { ...sourceException('DS-A11Y-HIT', { fixture: 'touch-panel', theme: 'light' }, 'DS-A11Y-HIT', '12x12;center-hit=true'), selector: '[data-audit-id="small"]' };
    validateAuditExceptions([source, runtime]);
    assert.equal(matchAuditException({ path: 'src/styles/example.css', rule: 'DS-COLOR-01', selector: '.probe', property: 'color', value: '#fff' }, [source])?.id, source.id);
    assert.equal(matchAuditException({ fixture: 'touch-panel', theme: 'light', rule: 'DS-A11Y-HIT', selector: runtime.selector, property: runtime.property, value: runtime.value }, [runtime])?.id, runtime.id);
    assert.equal(matchAuditException({ fixture: 'other-panel', theme: 'light', rule: 'DS-A11Y-HIT', selector: runtime.selector, property: runtime.property, value: runtime.value }, [runtime]), null);
    assert.throws(() => validateAuditExceptions([{ ...runtime, scope: { fixture: 'touch-*' } }]), /wildcards/);
    assert.throws(() => validateAuditExceptions([{ ...runtime, scope: { fixture: 'touch-panel', path: 'src/a.css' } }]), /exactly one/);
    assert.throws(() => validateAuditExceptions([{ ...runtime, scope: { fixture: 'touch*panel' } }]), /wildcards/);
  });

  void it('summarizes deterministically', () => {
    const report = { sourceRevision: 'abc', policyVersion: 1, findings: run('.probe { padding: 6px; color: #123456; }') };
    assert.deepEqual(summarize(report), summarize(report));
  });
});

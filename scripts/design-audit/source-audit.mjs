#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import ts from 'typescript';
import { matchAuditException, validateAuditExceptions } from './exception-schema.mjs';
import { auditChroma } from './source-chroma.mjs';
import { adminDensityPath, densityContract, densityMinimum, editorDensityFinding } from './source-density.mjs';
import { reportSpecimens } from './source-specimens.mjs';
export { matchAuditException, validateAuditExceptions } from './exception-schema.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(scriptDir, '../..');
const RULES = [
  'DS-TOKEN-01', 'DS-COLOR-01', 'DS-SPACE-01', 'DS-TYPE-01', 'DS-SHAPE-01',
  'DS-ELEVATION-01', 'DS-DENSITY-01', 'DS-STATE-01', 'DS-MEDIA-01', 'DS-SCOPE-01',
  'DS-AES-CHROMA', 'DS-AES-NEUTRAL', 'DS-AES-RAWCOLOR'
];
export const sourceRuleIds = Object.freeze([...RULES]);
const POSITIVE_TEMPLATE_GLOBS = [
  'src/**/*.ts', 'src/**/*.html', 'index.html', 'nodes.html', 'nodel.html', 'toolkit.html', 'components.html'
];
const RAW_COLOR = /(?:#[\da-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(\s*[^)]*\)|\b(?:white|black|transparent)\b)/ig;
const CSS_COLOR_PROPERTIES = new Set(['color', 'background', 'background-color', 'border', 'border-color', 'outline', 'outline-color', 'box-shadow', 'text-shadow', 'fill', 'stroke', 'caret-color', 'accent-color', 'filter']);
const SAFE_RAW_COLOR_FILE = /(?:^|\/)(?:00-tokens-base|50-editor-third-party)\.css$/;

function lineOf(node) { return node.source?.start?.line ?? 1; }
function ancestors(node) {
  const list = [];
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.type === 'atrule') list.unshift(`@${parent.name} ${parent.params}`.trim());
  return list;
}
function sourceContext(node) {
  let layer = null;
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.type === 'atrule' && parent.name === 'layer') layer = parent.params || '(anonymous)';
  return { layer, conditions: ancestors(node).filter((entry) => !entry.startsWith('@layer ')) };
}
function splitSelectors(selector) {
  const result = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    if (selector[index] === '(' || selector[index] === '[') depth += 1;
    else if (selector[index] === ')' || selector[index] === ']') depth = Math.max(0, depth - 1);
    else if (selector[index] === ',' && depth === 0) { result.push(selector.slice(start, index).trim()); start = index + 1; }
  }
  result.push(selector.slice(start).trim());
  return result.filter(Boolean);
}
function findException(finding, exceptions) { return matchAuditException(finding, exceptions); }
function severity(policy, rule) { return policy.rules?.[rule]?.severity ?? 'warning'; }
function addFinding(findings, policy, exceptions, info) {
  const finding = { severity: severity(policy, info.rule), classification: 'existing', ...info, exceptionId: null };
  const exception = findException(finding, exceptions);
  if (exception) {
    finding.classification = 'intentional-exception';
    finding.exceptionId = exception.id;
  }
  findings.push(finding);
}

export const validateExceptions = validateAuditExceptions;

function declarationsFrom(root, { rootDir, policy, exceptions, knownVariables = null, knownTokenValues = null, expanded = false }) {
  const findings = [];
  const declarations = [];
  const declaredVars = new Set(knownVariables ?? []);
  const tokenValues = new Map(knownTokenValues ?? []);
  root.walkDecls((decl) => {
    const selector = decl.parent?.type === 'rule' ? decl.parent.selector : '';
    const relativePath = path.relative(rootDir, decl.source?.input?.file ?? path.join(rootDir, 'src/styles.css')).split(path.sep).join('/');
    const base = { path: relativePath, line: lineOf(decl), selector, ...sourceContext(decl), property: decl.prop, value: decl.value.trim(), expectedRole: null };
    declarations.push({ decl, base });
    if (decl.prop.startsWith('--nodel-')) {
      declaredVars.add(decl.prop);
      tokenValues.set(decl.prop, decl.value.trim());
    }
  });
  for (const { decl, base } of declarations) {
    const { value } = base;
    for (const match of value.matchAll(/var\(\s*(--nodel-[\w-]+)\s*(?:,\s*([^)]*))?\)/g)) {
      const variable = match[1];
      const fallback = match[2]?.trim();
      if (!declaredVars.has(variable)) addFinding(findings, policy, exceptions, { ...base, rule: 'DS-TOKEN-01', explanation: `Custom property ${variable} is referenced but not declared in the inspected stylesheet graph; runtime/authored assignments may exist.`, classification: 'unverified' });
      const tokenValue = tokenValues.get(variable);
      const channelToken = tokenValue != null && /^\d{1,3}\s+\d{1,3}\s+\d{1,3}$/.test(tokenValue);
      const fullColorToken = tokenValue != null && /^(?:#[\da-f]{3,8}|(?:rgb|hsl|oklch|color)\()/i.test(tokenValue);
      const channelWrapper = new RegExp(`(?:rgb|rgba)\\(\\s*var\\(\\s*${variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(value);
      if (!decl.prop.startsWith('--nodel-') && (channelToken && !channelWrapper || fullColorToken && channelWrapper)) {
        addFinding(findings, policy, exceptions, { ...base, rule: 'DS-TOKEN-01', severity: 'error', explanation: channelToken ? `Channel token ${variable} is used without an rgb()/rgba() wrapper.` : `Full color token ${variable} is wrapped as channel data; use the full token directly.` });
      }
      if (fallback === '') addFinding(findings, policy, exceptions, { ...base, rule: 'DS-TOKEN-01', severity: 'error', explanation: `Custom property ${variable} has an empty fallback.` });
    }
    if (CSS_COLOR_PROPERTIES.has(decl.prop)) {
      for (const match of value.matchAll(RAW_COLOR)) {
        const utilityBacked = value.includes('var(--nodel-');
        if (utilityBacked || SAFE_RAW_COLOR_FILE.test(base.path)) continue;
        addFinding(findings, policy, exceptions, { ...base, rule: 'DS-COLOR-01', value: match[0], explanation: 'Literal color in a production stylesheet; token definitions, editor adapters, media payloads and authored content need distinct review.' });
        addFinding(findings, policy, exceptions, { ...base, rule: 'DS-AES-RAWCOLOR', value: match[0], explanation: 'Raw CSS color candidate outside the token-definition and editor-adapter files.' });
      }
    }
    if (/^(?:margin|padding|gap|row-gap|column-gap|inset|top|right|bottom|left|scroll-margin|scroll-padding)/.test(decl.prop) && /(?:\d+(?:\.\d+)?(?:px|rem|em)|\b(?:calc|min|max|clamp)\()/i.test(value)) {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-SPACE-01', explanation: 'Explicit geometric spacing value; includes approved optical values and functional geometry for report-only review.' });
    }
    if (['font-size', 'line-height', 'font-weight', 'letter-spacing'].includes(decl.prop) && !/^(?:(?:inherit|initial|unset|revert(?:-layer)?|normal)$|var\(--nodel-)/.test(value)) {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-TYPE-01', explanation: 'Typography role candidate; evaluate size, line-height and weight together.' });
    }
    if ((/radius/.test(decl.prop) || decl.prop === 'border-width') && !/^var\(--nodel-radius-/.test(value)) {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-SHAPE-01', explanation: 'Shape/stroke value candidate; directional and circular geometry are intentionally reported for human review.' });
    }
    if ((decl.prop.includes('shadow') || decl.prop === 'filter' && /drop-shadow/.test(value)) && value !== 'none' && !/^var\(--nodel-shadow-/.test(value)) {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-ELEVATION-01', explanation: 'Elevation value candidate; semantic none tokens and editor/status overlays remain valid roles.' });
    }
    if (decl.important || /!important\b/i.test(value)) {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-SCOPE-01', explanation: 'Important declaration is reported for scope review; accessibility overrides may be intentional.' });
    }
    if (/prefers-reduced-motion|prefers-contrast|forced-colors/.test(base.conditions.join(' ')) || decl.prop === 'forced-color-adjust' && value !== 'auto') {
      addFinding(findings, policy, exceptions, { ...base, rule: 'DS-MEDIA-01', explanation: 'Accessibility media-query/declaration candidate; rendered behavior requires browser confirmation.' });
    }
    for (const selector of splitSelectors(base.selector)) {
      const finding = editorDensityFinding({ ...base, selector });
      if (finding) addFinding(findings, policy, exceptions, finding);
      else if (base.property === densityMinimum && base.path !== adminDensityPath) {
        addFinding(findings, policy, exceptions, { ...base, selector, rule: 'DS-DENSITY-01', expectedRole: 'Admin density minimum is owned by the administration stylesheet', explanation: 'Density minimum is assigned outside its approved administration stylesheet.' });
      }
    }
  }
  for (const finding of auditChroma(declarations, policy)) addFinding(findings, policy, exceptions, finding);
  if (!expanded) root.walkRules((rule) => {
    for (const selector of splitSelectors(rule.selector ?? '')) {
      const interaction = selector.match(/:(?:hover|active)(?![\w-])/g);
      const guarded = /:enabled\b|:not\(\s*(?::disabled\b|\.is-disabled\b|\[aria-disabled\s*=\s*['"]?true)/.test(selector);
      if (interaction && !guarded) {
        addFinding(findings, policy, exceptions, { rule: 'DS-STATE-01', path: path.relative(rootDir, rule.source?.input?.file ?? '').split(path.sep).join('/'), line: lineOf(rule), selector, ...sourceContext(rule), property: 'selector state', value: interaction.join(', '), expectedRole: 'disabled/read-only interaction guard where applicable', explanation: 'Hover/active selector lacks a syntactic enabled/disabled exclusion guard; inherited runtime behavior may still guard it.' });
      }
    }
  });
  const sourcePath = path.relative(rootDir, root.source?.input?.file ?? '').split(path.sep).join('/');
  const checks = [];
  if (!expanded && sourcePath === adminDensityPath && Array.isArray(policy.source.densityHosts)) {
    const contract = densityContract(declarations, policy.source.densityHosts, splitSelectors, { path: sourcePath, line: 1, layer: null, conditions: [] });
    for (const finding of contract.findings) addFinding(findings, policy, exceptions, finding);
    checks.push(...contract.checks);
  }
  return { findings, checks };
}

export function analyzeCss(css, { file = 'src/styles.css', policy = defaultPolicy, exceptions = [], knownVariables = null, knownTokenValues = null } = {}) {
  const root = postcss.parse(css, { from: path.resolve(repositoryRoot, file) });
  return declarationsFrom(root, { rootDir: repositoryRoot, policy, exceptions, knownVariables, knownTokenValues });
}

export async function analyzeCssWithTailwind(css, { file = 'src/test.css', policy = defaultPolicy, exceptions = [], knownVariables = null, knownTokenValues = null, config = null } = {}) {
  const tailwindConfig = config ?? loadTailwindConfig(repositoryRoot, [path.join(repositoryRoot, 'index.html')]);
  const root = postcss.parse(css, { from: path.resolve(repositoryRoot, file) });
  const { findings, checks } = declarationsFrom(root, { rootDir: repositoryRoot, policy, exceptions, knownVariables, knownTokenValues });
  const expanded = await expandApplyForAnalysis(css, { file, rootDir: repositoryRoot, policy, exceptions, config: tailwindConfig, knownVariables, knownTokenValues });
  return { findings: [...findings, ...expanded.findings], checks, root: expanded.root };
}

const defaultPolicy = {
  version: 1,
  rules: Object.fromEntries(RULES.map((rule) => [rule, { severity: 'info' }])),
  bands: { chroma: { max: 0.3 }, neutralChromaMax: 0.02, neutralTokenPattern: 'nodel-(bg|fg|surface|border|muted|backdrop|subtle|divider)' },
  source: { entry: 'src/styles.css', templateGlobs: POSITIVE_TEMPLATE_GLOBS, densityHosts: ['nodel-console', 'nodel-actsig', 'nodel-log', 'nodel-params', 'nodel-bindings', 'nodel-editor'] }
};

async function readJson(relative) { return JSON.parse(await readFile(path.join(repositoryRoot, relative), 'utf8')); }
async function resolveStylesheetGraph(rootDir) {
  const entryPath = path.join(rootDir, 'src/styles.css');
  const entry = await readFile(entryPath, 'utf8');
  const imports = [...entry.matchAll(/^\s*@import\s+["']([^"']+)["'];\s*$/gm)].map((match) => match[1]);
  if (!imports.length || entry.replace(/^\s*@import\s+["'][^"']+["'];\s*$/gm, '').trim()) throw new Error('src/styles.css must be only explicit local @import declarations');
  const files = ['src/styles.css'];
  const contents = [];
  for (const specifier of imports) {
    if (!specifier.startsWith('./styles/') || specifier.includes('..')) throw new Error(`CSS import outside positive production style scope: ${specifier}`);
    const relative = path.posix.normalize(path.posix.join('src', specifier));
    if (!/^src\/styles\/[\w-]+\.css$/.test(relative) || files.includes(relative)) throw new Error(`Unsupported or duplicate CSS import: ${specifier}`);
    const filename = path.join(rootDir, relative);
    const text = await readFile(filename, 'utf8');
    contents.push({ relative, text });
    files.push(relative);
  }
  return { files, contents };
}
function loadTailwindConfig(rootDir, contentFiles) {
  const filename = path.join(rootDir, 'tailwind.config.ts');
  const source = ts.transpileModule(requireText(filename), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const localRequire = createProjectRequire(filename);
  vm.runInNewContext(`(function(require,module,exports){${source}\n})(require,module,module.exports)`, { require: localRequire, module, console, process }, { filename });
  const config = module.exports.default ?? module.exports;
  config.content = contentFiles;
  return config;
}
function requireText(filename) {
  // Synchronous read is deliberately limited to the one explicitly configured Tailwind entrypoint.
  return readFileSync(filename, 'utf8');
}
function createProjectRequire(filename) {
  return createRequire(filename);
}
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

async function processTailwind(css, config, from) {
  const result = await postcss([tailwindcss(config)]).process(css, { from, map: false });
  return result.root;
}

function collectApplyRecords(root, relative) {
  const records = [];
  root.walkAtRules('apply', (rule) => {
    const contexts = [];
    for (let parent = rule.parent; parent; parent = parent.parent) if (parent.type === 'atrule' && parent.name !== 'layer') contexts.unshift(parent.clone({ nodes: [] }));
    records.push({ path: relative, line: lineOf(rule), selector: rule.parent?.selector ?? '', utilities: rule.params.trim().split(/\s+/), layer: sourceContext(rule).layer, conditions: sourceContext(rule).conditions, parentRule: rule.parent, applyRule: rule, contexts });
  });
  return records;
}

async function expandApplyForAnalysis(css, { file, rootDir, policy, exceptions, config, knownVariables = null, knownTokenValues = null }) {
  const originalRoot = postcss.parse(css, { from: path.resolve(rootDir, file) });
  const records = collectApplyRecords(originalRoot, file);
  if (!records.length) return { findings: [], root: postcss.root(), count: 0 };
  const probes = postcss.root();
  for (const record of records) {
    const rule = record.parentRule.clone({ nodes: [] });
    rule.append(record.applyRule.clone());
    let subtree = rule;
    for (const context of [...record.contexts].reverse()) { context.append(subtree); subtree = context; }
    probes.append(subtree);
  }
  const root = await processTailwind(probes, config, path.resolve(rootDir, file));
  const { findings } = declarationsFrom(root, { rootDir, policy, exceptions, knownVariables, knownTokenValues, expanded: true });
  for (const finding of findings) {
    const record = records.find((item) => item.line === finding.line && item.selector === finding.selector);
    if (record) { finding.layer = record.layer; finding.conditions = record.conditions; }
  }
  return { findings, root, count: records.length };
}

async function collectTemplateFiles(rootDir, policy) {
  const { glob } = await import('node:fs/promises');
  const files = new Set();
  for (const pattern of policy.source.templateGlobs) {
    for await (const entry of glob(pattern, { cwd: rootDir, exclude: (name) => name.includes('experiments') || name.includes('topology') || name.startsWith('artifacts/') || name.startsWith('build/') || name.startsWith('dist/') || name.startsWith('node_modules/') })) {
      const relative = entry.split(path.sep).join('/');
      if (!/\.(?:html|ts)$/.test(relative) || relative.endsWith('.spec.ts') || relative.includes('/fixtures/')) continue;
      files.add(relative);
    }
  }
  return [...files].sort();
}
function unresolvedTemplateFinding(relative, line, expression) {
  return { rule: 'DS-AES-RAWCOLOR', severity: 'info', classification: 'unverified', path: relative, line, selector: null, layer: null, conditions: [], property: 'className interpolation', value: expression, expectedRole: null, explanation: 'Dynamic template/className expression was not evaluated; raw-color utility use is unresolved.', exceptionId: null };
}

export function analyzeTemplateContent(content, relative, policy, exceptions = []) {
  const findings = [];
  const classCandidates = [];
  const unresolvedLines = new Set();
  const captureDynamic = (index, expression) => {
    const line = content.slice(0, index).split('\n').length;
    const key = `${line}\u0000${expression}`;
    if (!unresolvedLines.has(key)) { unresolvedLines.add(key); findings.push(unresolvedTemplateFinding(relative, line, expression)); }
  };
  for (const match of content.matchAll(/(?:class|className)\s*=\s*(["'`])([^"'`]*?)\1/g)) {
    classCandidates.push({ candidate: match[2], index: match.index });
    if (/\$\{|\{\{?[^}]+\}\}?/.test(match[2])) captureDynamic(match.index, match[2]);
  }
  if (relative.endsWith('.ts')) {
    const source = ts.createSourceFile(relative, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const walk = (node) => {
      const name = node.name?.text;
      const classNameProperty = ['class', 'className'].includes(name);
      if ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && classNameProperty) {
        const value = node.initializer;
        if (value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))) classCandidates.push({ candidate: value.text, index: value.getStart(source) });
        else if (value) captureDynamic(value.getStart(source), value.getText(source).slice(0, 160));
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ['class', 'className'].includes(node.name.text) && node.initializer) {
        const value = node.initializer;
        if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) classCandidates.push({ candidate: value.text, index: value.getStart(source) });
        else captureDynamic(value.getStart(source), value.getText(source).slice(0, 160));
      }
      if (ts.isJsxAttribute(node) && ['class', 'className'].includes(node.name.text) && node.initializer && ts.isJsxExpression(node.initializer)) {
        const expression = node.initializer.expression;
        if (expression && (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))) classCandidates.push({ candidate: expression.text, index: expression.getStart(source) });
        else if (expression) captureDynamic(expression.getStart(source), expression.getText(source).slice(0, 160));
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ((ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'className') || (ts.isElementAccessExpression(node.left) && ts.isStringLiteral(node.left.argumentExpression) && node.left.argumentExpression.text === 'className'))) {
        const right = node.right;
        if (ts.isStringLiteral(right) || ts.isNoSubstitutionTemplateLiteral(right)) classCandidates.push({ candidate: right.text, index: right.getStart(source) });
        else captureDynamic(right.getStart(source), right.getText(source).slice(0, 160));
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
  const seen = new Set();
  for (const { candidate, index } of classCandidates) {
    const candidateKey = `${content.slice(0, index).split('\n').length}\u0000${candidate}`;
    if (seen.has(candidateKey)) continue;
    seen.add(candidateKey);
    if (!/(?:bg-(?:white|black|\[#)|text-(?:white|black|\[#)|border-(?:white|black|\[#)|#[\da-f]{3,8}\b|\brgb\()/i.test(candidate)) continue;
    const finding = { rule: 'DS-AES-RAWCOLOR', severity: severity(policy, 'DS-AES-RAWCOLOR'), classification: 'existing', path: relative, line: content.slice(0, index).split('\n').length, selector: null, layer: null, conditions: [], property: 'class', value: candidate, expectedRole: 'named Nodel semantic utility', explanation: 'Static template class contains a raw-color utility candidate; dynamic class/value construction remains unverified.', exceptionId: null };
    const exception = findException(finding, exceptions);
    if (exception) { finding.classification = 'intentional-exception'; finding.exceptionId = exception.id; }
    findings.push(finding);
  }
  return findings;
}

async function inspectTemplates(rootDir, files, policy, exceptions) {
  const findings = [];
  for (const relative of files) findings.push(...analyzeTemplateContent(await readFile(path.join(rootDir, relative), 'utf8'), relative, policy, exceptions));
  return findings;
}

export async function runAudit({ rootDir = repositoryRoot, policy = null, exceptions = null } = {}) {
  const effectivePolicy = policy ?? await readJson('design-audit/policy.json');
  const effectiveExceptions = validateExceptions(exceptions ?? await readJson('design-audit/exceptions.json'));
  const graph = await resolveStylesheetGraph(rootDir);
  const templateFiles = await collectTemplateFiles(rootDir, effectivePolicy);
  const config = loadTailwindConfig(rootDir, templateFiles);
  const findings = [];
  const sourceChecks = [];
  const styleRoots = graph.contents.map(({ relative, text }) => ({ relative, text, root: postcss.parse(text, { from: path.join(rootDir, relative) }) }));
  const applyRecords = [];
  let tailwindExpandedDeclarationCount = 0;
  // PostCSS retains the originating @apply line and selector when processing each ordered import.
  const expandedRoots = [];
  const knownVariables = new Set();
  const knownTokenValues = new Map();
  for (const { root } of styleRoots) root.walkDecls((decl) => { if (decl.prop.startsWith('--nodel-')) { knownVariables.add(decl.prop); knownTokenValues.set(decl.prop, decl.value.trim()); } });
  for (const { relative, text, root } of styleRoots) {
    const inspected = declarationsFrom(root, { rootDir, policy: effectivePolicy, exceptions: effectiveExceptions, knownVariables, knownTokenValues });
    findings.push(...inspected.findings);
    sourceChecks.push(...inspected.checks);
    const sourceApply = collectApplyRecords(root, relative);
    applyRecords.push(...sourceApply.map((record) => ({
      path: record.path, line: record.line, selector: record.selector, utilities: record.utilities,
      layer: record.layer, conditions: record.conditions, expansion: 'expanded-in-memory'
    })));
    if (sourceApply.length) {
      const expanded = await expandApplyForAnalysis(text, { file: relative, rootDir, policy: effectivePolicy, exceptions: effectiveExceptions, config, knownVariables, knownTokenValues });
      expandedRoots.push(expanded.root);
      findings.push(...expanded.findings);
      tailwindExpandedDeclarationCount += expanded.root.nodes.reduce((count, node) => { let current = count; node.walkDecls?.(() => current++); return current; }, 0);
    }
  }
  findings.push(...await inspectTemplates(rootDir, templateFiles, effectivePolicy, effectiveExceptions));
  const inspectedPaths = new Set([...graph.files, ...templateFiles]);
  const exceptionScopes = effectiveExceptions.map((exception) => {
    const { id, rule, scope } = exception;
    if (scope.fixture != null) return { id, rule, scope, collector: 'runtime', status: 'not-evaluated-by-source' };
    if (!inspectedPaths.has(scope.path)) return { id, rule, scope, collector: 'source', status: 'outside-inspected-source' };
    if (findings.some((finding) => finding.exceptionId === id)) return { id, rule, scope, collector: 'source', status: 'matched' };
    findings.push({ rule, severity: 'info', classification: 'unused-exception', path: scope.path, line: null, selector: scope.selector ?? null, layer: null, conditions: [], property: exception.property, value: exception.value, expectedRole: null, explanation: `Source exception ${id} did not match a finding in the inspected scope.`, exceptionId: id });
    return { id, rule, scope, collector: 'source', status: 'unmatched-in-inspected-source' };
  });
  const stable = findings.sort((a, b) => {
    const left = [a.path, String(a.line ?? 0).padStart(8, '0'), a.rule, a.selector ?? '', a.property ?? '', a.value ?? ''].join('\u0000');
    const right = [b.path, String(b.line ?? 0).padStart(8, '0'), b.rule, b.selector ?? '', b.property ?? '', b.value ?? ''].join('\u0000');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const revision = await gitRevision(rootDir);
  return {
    schemaVersion: 1,
    sourceRevision: revision,
    policyVersion: effectivePolicy.version,
    generatedBy: 'scripts/design-audit/source-audit.mjs',
    scope: graph.files,
    findings: stable,
    sourceChecks,
    exceptionScopes,
    specimens: await reportSpecimens(rootDir, styleRoots, sourceChecks, stable),
    limitations: [
      'Report-only candidate evidence; no CSS or template files were changed.',
      'Tailwind @apply was expanded in-memory with the repository Tailwind config; no build or dist write was performed.',
      'Custom properties assigned by runtime code, authored content, inline styles, or uninspected files may remain unresolved.',
      'Template scanning is positive-scope and static; dynamic classes are reported unverified, not executed.',
      'Aesthetic color bands measure statically resolved token chroma/hue, not alpha compositing, on-fill contrast, or a visual/accessibility verdict.',
      'Specimen source links identify markup/declarations and scoped source candidates, not the winning rendered cascade. In-memory rendered probes are outside production source scope.',
      'Fixture-scoped runtime exceptions are never evaluated for use by the source collector.'
    ],
    analysis: { tailwindApplyExpanded: expandedRoots.every((root) => { let found = false; root.walkAtRules('apply', () => { found = true; }); return !found; }), applyCount: applyRecords.length, applyRecords, templateGlobs: effectivePolicy.source.templateGlobs, templateFiles, positiveStyleImports: graph.files.slice(1), tailwindExpandedDeclarationCount }
  };
}

async function gitRevision(rootDir) {
  try {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    return (await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: rootDir })).stdout.trim();
  } catch { return 'unavailable'; }
}
export function summarize(report) {
  const rules = Object.fromEntries(RULES.map((rule) => [rule, { total: 0, existing: 0, exceptions: 0, unverified: 0 }]));
  for (const finding of report.findings) {
    if (!rules[finding.rule]) continue;
    rules[finding.rule].total += 1;
    if (finding.classification === 'existing') rules[finding.rule].existing += 1;
    if (finding.classification === 'intentional-exception') rules[finding.rule].exceptions += 1;
    if (finding.classification === 'unverified') rules[finding.rule].unverified += 1;
  }
  return { sourceRevision: report.sourceRevision, policyVersion: report.policyVersion, findingCount: report.findings.length, rules,
    specimens: Object.fromEntries(Object.entries(report.specimens ?? {}).map(([id, item]) => [id, { status: item.status, checks: item.checks.length, findings: item.findings.length }])) };
}

async function main() {
  const args = process.argv.slice(2);
  const output = args.length === 2 && args[0] === '--output' ? args[1] : args.length === 1 ? args[0] : null;
  if (!output || output.startsWith('-')) throw new Error('Usage: node scripts/design-audit/source-audit.mjs --output <new-output-directory>');
  const outputDir = path.resolve(output);
  await mkdir(path.dirname(outputDir), { recursive: true });
  try {
    await mkdir(outputDir); // Reserve an unused run directory atomically, including against concurrent collectors.
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Refusing to reuse source audit output directory: ${outputDir}`, { cause: error });
    throw error;
  }
  const report = await runAudit();
  const summary = summarize(report);
  await writeFile(path.join(outputDir, 'source-audit.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  await writeFile(path.join(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
  process.stdout.write(`Design source audit: ${summary.findingCount} report-only records\n`);
  for (const [rule, counts] of Object.entries(summary.rules)) process.stdout.write(`  ${rule}: ${counts.total} (existing ${counts.existing}, exceptions ${counts.exceptions}, unverified ${counts.unverified})\n`);
  process.stdout.write(`JSON: ${path.join(outputDir, 'source-audit.json')}\nSummary: ${path.join(outputDir, 'summary.json')}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { process.stderr.write(`${error.stack ?? error}\n`); process.exitCode = 1; });

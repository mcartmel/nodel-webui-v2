import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static reconciliation only: no imports of application/test code, browser or output writes.
const root = fileURLToPath(new URL('../../', import.meta.url));
const registerPath = 'docs/design-audit/coverage-register.md';
const artifactRoot = 'build/design-audit/4ae4107-r1';
const provenancePath = `${artifactRoot}/provenance.json`;
const retainedReportPath = `${artifactRoot}/pilot-validator-fix-20261203T0140Z/playwright-report.json`;
const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && args[0] === '--retained-pilot'), 'Usage: node scripts/design-audit/validate-coverage-register.mjs [--retained-pilot]');
const checkPilot = args.length === 1;
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const capture = (text, pattern, name) => {
  const match = text.match(pattern);
  assert(match?.[1], `Could not locate ${name} in canonical source`);
  return match[1];
};
const matches = (text, pattern) => Array.from(text.matchAll(pattern), (match) => match[1]);
const quoted = (text) => matches(text, /'([^']+)'/g);
const unique = (list, name) => assert.equal(new Set(list).size, list.length, `Duplicate ${name}`);
const sameItems = (actual, expected, name) => {
  assert.deepEqual([...new Set(actual)].sort(), [...new Set(expected)].sort(), name);
};

const register = read(registerPath);
const familyPattern = '(?:CSS|TW|PR|CC|RT|CAT|NB)-[0-9]{2}';
const rowStart = new RegExp(`^\\| ${familyPattern}(?:-| )`);
const idPattern = new RegExp(`^(${familyPattern})-[a-zA-Z0-9-]+$`);
const statuses = ['covered', 'verified', 'missing', 'excepted', 'not-applicable'];
const cases = register.split('\n').filter((line) => rowStart.test(line)).map((line) => {
  const cells = line.slice(1, -1).split('|').map((part) => part.trim());
  assert(line.endsWith('|') && cells.length === 7 && cells.every(Boolean), `Malformed coverage row: ${line}`);
  const [id, item, variant, state, context, status, evidence] = cells;
  const ancestry = id.match(idPattern)?.[1];
  assert(ancestry && statuses.includes(status), `Invalid ID/status: ${id} (${status})`);
  if (status === 'verified') assert(/^Pilot:DA-PILOT-[A-Z-]+ /.test(evidence), `No retained card reference for ${id}`);
  return { id, ancestry, item, variant, state, context, status, evidence };
});
unique(cases.map(({ id }) => id), 'case ID');
unique(cases.map(({ item, variant, state, context }) => JSON.stringify([item, variant, state, context])), 'item/variant/state/context tuple');
const legacyFamilyCounts = { CSS: 8, TW: 5, PR: 10, CC: 47, RT: 1, CAT: 4, NB: 4 };
const ancestry = Object.entries(legacyFamilyCounts).flatMap(([family, count]) => (
  Array.from({ length: count }, (_, index) => `${family}-${String(index + 1).padStart(2, '0')}`)
));
sameItems(cases.map((row) => row.ancestry), ancestry, 'Legacy ancestry prefixes');
const inFamily = (prefix) => cases.filter(({ id }) => id.startsWith(`${prefix}-`));

const imports = matches(read('src/styles.css'), /^@import '\.\/styles\/([^']+)';$/gm);
const orderedModules = inFamily('CSS').filter(({ state }) => state === 'import position');
assert.equal(imports.length, 8, 'Expected frozen inventory of eight stylesheet imports');
assert.deepEqual(orderedModules.map(({ item }) => item), imports, 'Stylesheet import order');
sameItems(inFamily('CSS').map(({ item }) => item), imports, 'Stylesheet cases');

const tailwind = read('tailwind.config.ts');
const aliasKeys = (key, indent) => {
  const spaces = ' '.repeat(indent);
  const body = capture(tailwind, new RegExp(`^${spaces}${key}: \\{\\n([\\s\\S]*?)^${spaces}\\}`, 'm'), `Tailwind ${key}`);
  return matches(body, new RegExp(`^${spaces}  '?([a-zA-Z0-9-]+)'?:`, 'gm'));
};
const aliasGroups = [aliasKeys('nodel', 8), aliasKeys('borderRadius', 6), aliasKeys('boxShadow', 6),
  [...aliasKeys('fontSize', 6), ...aliasKeys('fontFamily', 6)], aliasKeys('opacity', 6)];
assert.deepEqual(aliasGroups.map((group) => group.length), [26, 4, 6, 3, 4], 'Frozen Tailwind alias counts');
aliasGroups.forEach((group, index) => sameItems(inFamily(`TW-0${index + 1}`).map(({ item }) => item), group, `Tailwind group ${index + 1}`));

const semanticClasses = quoted(capture(read('src/component-contract/styles.ts'), /semanticClasses: named\(\[([^\]]+)\]/, 'semantic class export'));
for (const name of semanticClasses) {
  assert(inFamily('PR').some(({ item }) => item === `.${name}`), `Missing semantic class .${name}`);
}

const owners = ['custom-layout', 'custom-controls', 'custom-content', 'core-elements', 'internal-hosts'];
const definitions = owners.flatMap((owner) => matches(read(`src/component-contract/${owner}.ts`), /^ {4}name: '(nodel-[^']+)',?$/gm));
const registry = quoted(capture(read('src/component-contract/registry.ts'), /const historicalContractOrder: string\[\] = \[([^\]]+)\]/, 'registry order'));
unique(definitions, 'component ownership');
unique(registry, 'registry element');
assert.equal(registry.length, 51);
sameItems(definitions, registry, 'Owner modules vs. registry');
sameItems(inFamily('CC').map(({ item }) => item), registry, 'Component cases');

const routes = quoted(capture(read('scripts/release-contract.mjs'), /const stableReleasePages = Object\.freeze\(\[([^\]]+)\]/, 'stable route contract'));
assert.equal(routes.length, 5);
sameItems(inFamily('RT').map(({ item }) => item), routes, 'Route cases');

const leaves = matches(read('components.html'), /<h1 class="nodel-catalogue-title">([^<]+)<\/h1>/g).map((item) => item.replaceAll('&amp;', '&'));
const navRoutes = quoted(capture(read('e2e/catalogue-navigation.spec.ts'), /const leafRoutes = \[([^\]]+)\]/, 'catalogue nav loop'));
const navRows = inFamily('CAT').filter(({ evidence }) => evidence === 'Nav loop.');
assert.equal(leaves.length, 39);
assert.deepEqual(navRows.map(({ item }) => item), leaves, 'Catalogue leaves in source order');
assert.deepEqual(navRows.map(({ variant }) => variant), navRoutes, 'Catalogue route cases vs. tested nav loop');
sameItems(inFamily('CAT').map(({ item }) => item), leaves, 'All catalogue row titles');

const fixtureFiles = readdirSync(join(root, 'e2e/fixtures')).filter((path) => path.endsWith('.html'));
assert.equal(fixtureFiles.length, 6);
sameItems(inFamily('NB').map(({ item }) => item), fixtureFiles, 'Fixture cases');

for (const match of register.matchAll(/\]\((\.\.?\/[^)#]+)(?:#(L\d+(?:-L\d+)?))?(?:#[^)]+)?\)/g)) {
  const [, relativeUrl, lineRange] = match;
  const linkedPath = resolve(root, dirname(registerPath), relativeUrl);
  // Ignored reports are optional; the selected retained pair is validated below.
  if (linkedPath.startsWith(join(root, artifactRoot) + '/')) continue;
  const text = read(linkedPath);
  if (lineRange) {
    const [start, end = start] = lineRange.slice(1).split('-L').map(Number);
    assert(start >= 1 && end >= start && end <= text.split('\n').length, `Bad source anchor ${relativeUrl}#${lineRange}`);
  }
}

if (checkPilot) {
  const provenance = JSON.parse(read(provenancePath));
  const report = JSON.parse(read(retainedReportPath));
  const { runId, sourceCommit } = report.config.metadata.designAudit;
  assert.equal(runId, provenance.runId);
  assert.equal(sourceCommit, provenance.sourceCommit);
  assert(register.includes(sourceCommit));
  assert.deepEqual(routes.filter((route) => !provenance.build.files[route]), [], 'Retained build inventory route files');
  const { expected, unexpected, flaky, skipped } = report.stats;
  assert.deepEqual({ expected, unexpected, flaky, skipped }, { expected: 10, unexpected: 0, flaky: 0, skipped: 0 });
  assert.equal(report.errors.length, 0);

  const projects = { L: 'chromium-light-desktop', F: 'chromium-forced-colors' };
  const specsIn = (suites) => suites.flatMap((suite) => [...(suite.specs ?? []), ...specsIn(suite.suites ?? [])]);
  const specs = specsIn(report.suites);
  assert.equal(specs.length, 5, 'Exactly five pilot specs');
  const cardsByProject = new Set();
  const pngs = [];
  const decode = (attachment) => JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
  for (const spec of specs) {
    assert.equal(spec.file, 'design-audit/pilot.spec.ts');
    unique(spec.tests.map((test) => test.projectName), `project in ${spec.title}`);
    sameItems(spec.tests.map((test) => test.projectName), Object.values(projects), `Projects in ${spec.title}`);
    for (const test of spec.tests) {
      assert.equal(test.status, 'expected');
      assert.equal(test.expectedStatus, 'passed');
      assert.equal(test.results.length, 1);
      const [result] = test.results;
      assert.equal(result.status, 'passed');
      const cards = result.attachments.filter(({ name }) => name.startsWith('pilot-card-'));
      const audits = result.attachments.filter(({ name }) => name.startsWith('design-audit-'));
      assert(cards.length > 0 && cards.length === audits.length, `Missing paired attachments for ${spec.title}`);
      const auditByCase = new Map(audits.map(decode).map((audit) => [audit.card.caseId, audit]));
      for (const attachment of cards) {
        const card = decode(attachment);
        assert.equal(attachment.name, `pilot-card-${card.caseId}`);
        const audit = auditByCase.get(card.caseId);
        assert(audit && Array.isArray(audit.records), `Missing audit for ${card.caseId}`);
        assert.equal(audit.project, test.projectName);
        assert.equal(audit.runId, runId);
        assert.equal(audit.sourceRevision, sourceCommit);
        assert.equal(audit.fixture, card.fixture);
        assert.equal(card.sourceCommit, sourceCommit);
        assert.equal(card.runId, runId);
        assert.equal(card.project, test.projectName);
        const key = `${test.projectName}:${card.caseId}`;
        assert(!cardsByProject.has(key), `Duplicate retained card ${key}`);
        cardsByProject.add(key);
      }
      for (const attachment of result.attachments.filter((entry) => entry.contentType === 'image/png')) {
        assert.equal(Buffer.from(attachment.body, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        pngs.push(`${test.projectName}:${attachment.name}`);
      }
    }
  }
  const casesWithResults = cases.filter(({ status }) => status === 'verified');
  for (const row of casesWithResults) {
    const project = projects[row.context.match(/^pilot ([LF]),/)?.[1]];
    const cardId = row.evidence.match(/^Pilot:(DA-PILOT-[A-Z-]+) /)[1];
    assert(project && cardsByProject.has(`${project}:${cardId}`), `No matching project/card in retained report: ${row.id}`);
  }
  assert.equal(cardsByProject.size, 16);
  unique(pngs, 'retained fixture PNG');
  sameItems(pngs, Object.values(projects).flatMap((project) => (
    ['node-list.png', 'config-bindings.png', 'authored-touch-panel.png'].map((file) => `${project}:${file}`)
  )), 'Retained fixture PNGs');
  console.log(`Retained pilot: ${expected}/10 passed; ${cardsByProject.size} paired audit/card attachments; ${pngs.length} PNGs.`);
}

const counts = Object.fromEntries(statuses.map((status) => [status, cases.filter((row) => row.status === status).length]));
const byFamily = Object.keys(legacyFamilyCounts).map((family) => `${family} ${inFamily(family).length}`).join(', ');
console.log(`${cases.length} unique atomic cases (${byFamily}) across ${ancestry.length} legacy prefixes:`, counts);
console.log(`Source inventory: ${imports.length} CSS imports, ${aliasGroups.flat().length} Tailwind aliases/stacks, ${semanticClasses.length} exported semantic classes, ${registry.length} component contracts, ${routes.length} stable routes, ${leaves.length} catalogue leaves, ${fixtureFiles.length} HTML fixtures.`);

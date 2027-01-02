import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean | string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  if?: string;
  'continue-on-error'?: boolean | string;
  needs?: string[];
  steps?: WorkflowStep[];
}

interface Workflow {
  jobs: Record<string, WorkflowJob | undefined>;
}

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (source: string) => unknown };

async function loadWorkflow(path: string): Promise<Workflow> {
  return yaml.load(await readFile(path, 'utf8')) as Workflow;
}

function requiredJob(workflow: Workflow, name: string): WorkflowJob {
  const job = workflow.jobs[name];
  if (!job) throw new Error(`${name} job is missing`);
  return job;
}

function requiredStep(job: WorkflowJob, name: string): WorkflowStep {
  const step = job.steps?.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`${name} step is missing`);
  return step;
}

function expectStepOrder(steps: WorkflowStep[], ...ordered: WorkflowStep[]) {
  let previous = -1;
  for (const step of ordered) {
    const index = steps.indexOf(step);
    expect(index, `${step.name} is in the required step order`).toBeGreaterThan(previous);
    previous = index;
  }
}

const rebuildOrRewriteInventory = /npm run build(?:[:\s]|$)|vite build\b|npm run verify:dist\b[^\n]*--write\b/;

interface CiActionManifestEntry {
  name: string;
  version: string;
  sha: string;
}

interface CiActionManifest {
  schemaVersion: number;
  actions: CiActionManifestEntry[];
}

interface BrowserTestEnvironment {
  schemaVersion: number;
  image: string;
  platform: string;
  playwrightVersion: string;
  fontFamily: string;
  fontconfigFile: string;
}

describe('release metadata', () => {
  it('keeps the lockfile and release notes aligned with the package version', async () => {
    const packageJson = JSON.parse(await readFile(resolve(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    const packageLock = JSON.parse(await readFile(resolve(process.cwd(), 'package-lock.json'), 'utf8')) as {
      version: string;
      packages: { '': { version: string } };
    };
    const notes = await readFile(resolve(process.cwd(), 'RELEASE_NOTES.md'), 'utf8');
    expect(packageLock.version).toBe(packageJson.version);
    expect(packageLock.packages[''].version).toBe(packageJson.version);
    expect(notes.split(/\r?\n/)).toContain(`## ${packageJson.version}`);
  });
});

async function readWorkflowContents(root: string) {
  const workflowDirectory = resolve(root, '.github/workflows');
  const entries = await readdir(workflowDirectory, { withFileTypes: true });
  const workflowNames = entries
    .filter((entry) => entry.isFile() && /\.(?:yml|yaml)$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (workflowNames.length === 0) throw new Error('No workflow files found');
  return Promise.all(workflowNames.map((name) => readFile(resolve(workflowDirectory, name), 'utf8')));
}

function sectionBetween(source: string, heading: string, nextHeading: string) {
  const start = source.indexOf(heading);
  const end = source.indexOf(nextHeading, start + heading.length);
  if (start < 0 || end < 0) throw new Error(`Missing section: ${heading}`);
  return source.slice(start, end);
}

function validateCiActionsManifest(value: unknown, workflows: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('CI action manifest must be an object');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join('\0') !== 'actions\0schemaVersion') throw new Error('CI action manifest has unexpected fields');
  if (record.schemaVersion !== 1 || !Array.isArray(record.actions)) throw new Error('CI action manifest schema is invalid');

  const actions = record.actions as unknown[];
  const approved = new Map<string, CiActionManifestEntry>();
  const shas = new Set<string>();
  for (const value of actions) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('CI action entry must be an object');
    const entry = value as Record<string, unknown>;
    if (Object.keys(entry).sort().join('\0') !== 'name\0sha\0version') throw new Error('CI action entry has unexpected fields');
    if (typeof entry.name !== 'string' || !/^actions\/[a-z0-9-]+$/.test(entry.name)) throw new Error('CI action name is invalid');
    if (typeof entry.version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(entry.version)) throw new Error('CI action version is invalid');
    if (typeof entry.sha !== 'string' || !/^[0-9a-f]{40}$/.test(entry.sha)) throw new Error('CI action SHA is invalid');
    if (approved.has(entry.name)) throw new Error(`Duplicate CI action name: ${entry.name}`);
    if (shas.has(entry.sha)) throw new Error(`Duplicate CI action SHA: ${entry.sha}`);
    const approvedEntry = entry as unknown as CiActionManifestEntry;
    approved.set(approvedEntry.name, approvedEntry);
    shas.add(approvedEntry.sha);
  }
  if ([...approved.keys()].join('\0') !== [...approved.keys()].sort().join('\0')) throw new Error('CI action entries must be sorted by name');

  const used = new Set<string>();
  for (const workflow of workflows) {
    for (const line of workflow.split('\n').filter((candidate) => candidate.includes('uses:'))) {
      const match = line.match(/^\s*uses:\s+([^\s#]+)\s+#\s*(v\d+\.\d+\.\d+)\s*$/);
      if (!match) throw new Error(`Malformed uses line: ${line}`);
      const specifier = match[1];
      const version = match[2];
      if (!specifier || !version) throw new Error(`Incomplete uses line: ${line}`);
      const parts = specifier.split('@');
      if (parts.length !== 2) throw new Error(`Malformed action specifier: ${specifier}`);
      const [name, sha] = parts;
      if (!name || !sha || !/^actions\/[a-z0-9-]+$/.test(name)) throw new Error(`Unapproved action owner: ${specifier}`);
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Mutable or malformed action reference: ${specifier}`);
      const entry = approved.get(name);
      if (!entry) throw new Error(`Missing CI action approval: ${name}`);
      if (entry.sha !== sha || entry.version !== version) throw new Error(`CI action approval mismatch: ${name}`);
      used.add(name);
    }
  }
  for (const name of approved.keys()) if (!used.has(name)) throw new Error(`Unused CI action approval: ${name}`);
  return value as CiActionManifest;
}

function validateBrowserTestEnvironment(value: unknown, workflows: string[], playwrightDependency: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Browser test environment must be an object');
  const policy = value as Record<string, unknown>;
  if (Object.keys(policy).sort().join('\0') !== 'fontFamily\0fontconfigFile\0image\0platform\0playwrightVersion\0schemaVersion') {
    throw new Error('Browser test environment has unexpected fields');
  }
  if (policy.schemaVersion !== 1) throw new Error('Browser test environment schema is invalid');
  if (typeof policy.image !== 'string' || !/^mcr\.microsoft\.com\/playwright:v\d+\.\d+\.\d+-noble@sha256:[0-9a-f]{64}$/.test(policy.image)) {
    throw new Error('Browser test image must use an exact Noble tag and digest');
  }
  if (policy.platform !== 'linux/amd64') throw new Error('Browser test platform must be linux/amd64');
  if (typeof policy.playwrightVersion !== 'string' || playwrightDependency.replace(/^[~^]/, '') !== policy.playwrightVersion) {
    throw new Error('Browser test Playwright version does not match package.json');
  }
  if (policy.image !== `mcr.microsoft.com/playwright:v${policy.playwrightVersion}-noble@${policy.image.split('@')[1]}`) {
    throw new Error('Browser test image tag does not match Playwright version');
  }
  if (policy.fontFamily !== 'DejaVu Sans' || policy.fontconfigFile !== 'e2e/playwright-fontconfig.conf') {
    throw new Error('Browser test font policy is invalid');
  }
  for (const workflow of workflows.filter((candidate) => candidate.includes('npm run test:browser:dist'))) {
    const browserTest = workflow.indexOf('npm run test:browser:dist');
    const preflight = workflow.indexOf('npm run test:browser:preflight');
    if (preflight < 0 || preflight > browserTest) throw new Error('Browser workflow must preflight the pinned environment');
    if (workflow.includes('playwright install')) throw new Error('Browser workflow must not install browsers outside the pinned image');
  }
  return value as BrowserTestEnvironment;
}

describe('V1 migration and release guidance', () => {
  it('documents every Stage 9 migration mapping', async () => {
    const guidance = await readFile(resolve(process.cwd(), 'docs/web-components.md'), 'utf8');
    const mappings = [
      ['`showevent` + `showeventarg`', '`visibility="Signal.path"`'],
      ['`showvalue`', '`visible-value` / `visible-values`'],
      ['`confirm="code"`', '`confirm-mode="code"`'],
      ['`<link url>`', '`<nodel-link href>`'],
      ['`<link node>`', '`<nodel-link node>`'],
      ['Parent status event link', '`<nodel-link event-binding>`'],
      ['`<page action>`', '`nodel-page action` / `actions`'],
      ['`<status page>`', '`<nodel-link href="#PageId">`'],
      ['`<footer>`', '`nodel-footer`'],
      ['`<panel event>`', '`nodel-markdown signal`'],
      ['Magic `Title`', '`nodel-app signal` / `signals`'],
      ['Magic `Clock`', '`nodel-clock signal`'],
      ['`range type="mute"`', '`nodel-fader` and `nodel-toggle`'],
      ['Bootstrap push/pull', '`order`']
    ];

    for (const [legacy, replacement] of mappings) {
      expect(guidance, legacy).toContain(legacy);
      expect(guidance, replacement).toContain(replacement);
    }
  });

  it('documents intentional exclusions and required release caveats', async () => {
    const guidance = await readFile(resolve(process.cwd(), 'docs/web-components.md'), 'utf8');
    const releaseNotes = await readFile(resolve(process.cwd(), 'RELEASE_NOTES.md'), 'utf8');
    const architecture = await readFile(resolve(process.cwd(), 'docs/architecture.md'), 'utf8');

    for (const phrase of [
      'Node search inside the node drawer',
      'Integrated range mute',
      'Arbitrary Font Awesome or Glyphicon class names',
      'Smart-panel detection, forced zoom, and touch workarounds',
      'Native V1 XML/XSL rendering in V2',
      'Automatic `pages/@css` and `pages/@js` loading',
      'Blocking offline UI on core pages'
    ]) {
      expect(guidance).toContain(phrase);
    }
    expect(guidance).toContain('case-sensitively');
    expect(guidance).toContain('not an authorization boundary');
    expect(guidance).toContain('does not remove the legacy V1 path');
    expect(releaseNotes).toContain('blocking offline modal');
    expect(releaseNotes).toContain('case-sensitive');
    expect(releaseNotes).toContain('does not replace backend authentication or authorization');
    expect(releaseNotes).toContain('legacy V1 loader');
    expect(architecture).toContain('`RELEASE_NOTES.md`');
    expect(architecture).toContain('does not make Java Nodel\'s unlocked, unconditional script write atomic');
    expect(architecture).toContain('does not delete an incomplete destination automatically');
    expect(architecture).toContain('creation returns no ownership token');
    expect(architecture).toContain('normal explicitly confirmed node-removal workflow');
  });

  it('keeps the shortcut documentation example copyable and well formed', async () => {
    const guidance = await readFile(resolve(process.cwd(), 'docs/web-components.md'), 'utf8');
    expect(guidance).toContain('<nodel-shortcut key=" " actions="FirstAction; SecondAction:trigger" arg="42" arg-type="number" label="run the sequence" confirm="Run this sequence?">\n</nodel-shortcut>');
    expect(guidance).not.toContain('></n+</nodel-shortcut>');
    const example = guidance.match(/<nodel-shortcut key=" " actions="FirstAction; SecondAction:trigger"[\s\S]*?<\/nodel-shortcut>/)?.[0];
    expect(example).toBeDefined();
    const template = document.createElement('template');
    template.innerHTML = example ?? '';
    expect(template.content.querySelector('nodel-shortcut')?.getAttribute('key')).toBe(' ');
    expect(template.content.querySelector('nodel-shortcut')?.getAttribute('actions')).toContain(':trigger');
  });

  it('documents Stage 7 contracts, recovery, coverage, and evidence', async () => {
    const guidance = await readFile(resolve(process.cwd(), 'docs/web-components.md'), 'utf8');
    const notes = await readFile(resolve(process.cwd(), 'RELEASE_NOTES.md'), 'utf8');
    const architecture = await readFile(resolve(process.cwd(), 'docs/architecture.md'), 'utf8');
    for (const phrase of [
      'recommended custom UI first', 'advanced core assistance', 'hidden internal entries', 'Ctrl/Cmd+Space',
      'arbitrary Tailwind output', 'does not call action or signal endpoints', 'infer or index point names',
      'Empty, node-only, target-only, and complete binding rows', 'incomplete saved rows remain inactive and are displayed as Unset',
      'Refresh results', 'Revert changes', 'dirty-preserved',
      'invalid typed or enum values still block', 'preserves unknown metadata', 'do not block Save',
      'schemaVersion', 'element audience', 'ignoring unknown additive fields', 'initialization-time navigation inputs',
      '/REST/nodeURLs', 'target-node `REST/actions` or `REST/events`'
    ]) expect(guidance).toContain(phrase);
    for (const phrase of [
      'Component Contract Data Flow', 'Editor Authoring Pipeline', 'Lazy Component Failure Path',
      'Quality And Coverage Policy', 'Decomposition Boundaries', 'SBOM.cdx.json', 'THIRD-PARTY-LICENSES.json',
      '90% lines', '85% branches', 'fifth hotspot boundary'
    ]) expect(architecture).toContain(phrase);
    for (const phrase of [
      '**Breaking:**', '**Additive:**', '**Informational/operational:**', 'Native HTML/XML completion',
      'generation-deduplicated app toast', 'CycloneDX `SBOM.cdx.json`', 'schema-5 hash binding',
      'no automatic ratchet'
    ]) expect(notes).toContain(phrase);
    expect(notes).toContain('## Unreleased');
    expect(notes).toContain('`show-filter` and `show-total`');
    expect(notes).not.toContain('## 0.1.3');
    expect(guidance).not.toContain('show-filter');
    expect(guidance).not.toContain('show-total');
  });

  it('documents safe Pro token bootstrap without inline assignment', async () => {
    const guidance = await readFile(resolve(process.cwd(), 'docs/web-components.md'), 'utf8');

    expect(guidance).toContain('read -s -p "Font Awesome Pro token: " FONTAWESOME_PACKAGE_TOKEN');
    expect(guidance).toContain('npm run build:pro:preview -- --version 7.3.1');
    expect(guidance).toContain('FONTAWESOME_PACKAGE_TOKEN');
    expect(guidance).not.toContain('FONTAWESOME_PACKAGE_TOKEN=... npm run build:pro:preview -- --version 7.3.1');
    expect(guidance).not.toContain('FONTAWESOME_PACKAGE_TOKEN=');
  });

  it('tests the exact built dist before deployment or packaging', async () => {
    const buildWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/build.yml'), 'utf8');
    const releaseWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/release.yml'), 'utf8');

    expect(buildWorkflow).toContain('npm run test:browser:preflight');
    expect(buildWorkflow).toContain('npm run build:preview');
    expect(buildWorkflow).toContain('npm run lint');
    expect(buildWorkflow).toContain('npm run typecheck');
    expect(buildWorkflow).toContain('npm run check:jsviews');
    expect(buildWorkflow).toContain('npm run test:coverage');
    expect(buildWorkflow).toContain('npm run verify:dependencies');
    expect(buildWorkflow).toContain('node scripts/verify-release-gate.mjs --icon-profile free');
    expect(buildWorkflow).toContain('npm run verify:dist -- --write --json');
    expect(buildWorkflow).toContain('npm run test:browser:dist');
    expect(buildWorkflow).toContain('node scripts/deploy.mjs --target ./build/deploy-preview');
    expect(buildWorkflow).toContain('node scripts/deploy.mjs --target ./build/stage11-host/custom/content');
    expect(buildWorkflow).toContain('npm run test:deployment:smoke');
    expect(buildWorkflow).toContain('npm run verify:dist -- --check --json');
    const buildBrowserJob = buildWorkflow.slice(buildWorkflow.indexOf('Download exact tested dist and inventory'));
    expect(buildBrowserJob).toContain('npm run generate:icons:free');
    expect(buildBrowserJob.indexOf('npm run generate:icons:free')).toBeLessThan(buildBrowserJob.indexOf('npm run test:browser:dist'));
    expect(releaseWorkflow).toContain('npm run test:browser:preflight');
    expect(releaseWorkflow).toContain('node scripts/verify-release-gate.mjs --icon-profile free');
    expect(releaseWorkflow).toContain('npm run test:browser:dist');
    expect(releaseWorkflow).toContain('npm run test:deployment:smoke');
    expect(releaseWorkflow).toContain('npm run build:preview');
    expect(releaseWorkflow).toContain('npm run verify:dependencies');
    expect(releaseWorkflow).toContain('npm run verify:dist -- --check --json');
    const browserJob = requiredJob(await loadWorkflow('.github/workflows/release.yml'), 'browser-tests');
    const preflight = requiredStep(browserJob, 'Verify pinned browser and font environment');
    const icons = requiredStep(browserJob, 'Generate Free icon assets for Vite preview');
    const runner = requiredStep(browserJob, 'Run assigned browser projects against exact dist');
    expect(preflight.run).toContain('npm run test:browser:preflight');
    expect(icons.run).toContain('npm run generate:icons:free');
    expect(runner.run).toContain('npm run test:browser:dist --');
    expectStepOrder(browserJob.steps ?? [], preflight, icons, runner);
    expect(browserJob.steps?.map(({ run }) => run).join('\n')).not.toMatch(rebuildOrRewriteInventory);
    expect(releaseWorkflow).toContain('Download exact tested dist and inventory');
    expect(releaseWorkflow).toContain('Download exact dependency evidence');
    expect(releaseWorkflow).toContain('--notes-file RELEASE_NOTES.md');
    expect(releaseWorkflow).not.toContain('--generate-notes');
    expect(releaseWorkflow).toContain('release_args=()');
    expect(releaseWorkflow).toContain('core_version="${version%%+*}"');
    expect(releaseWorkflow).toContain('release_args+=(--prerelease)');
    expect(releaseWorkflow).toContain('"${release_args[@]}"');
    expect(releaseWorkflow).toContain('git ls-remote origin "refs/tags/${GITHUB_REF_NAME}" "refs/tags/${GITHUB_REF_NAME}^{}"');
    expect(releaseWorkflow).toContain('peeled_object');
    expect(releaseWorkflow).toContain('Remote origin tag ${GITHUB_REF_NAME} is absent or no longer resolves to ${GITHUB_SHA}');
    expect(releaseWorkflow.indexOf('git ls-remote origin')).toBeLessThan(releaseWorkflow.indexOf('gh release create'));
  });

  it('pins CI actions and separates quality artifacts from slower consumers', async () => {
    const root = resolve(process.cwd());
    const buildWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/build.yml'), 'utf8');
    const releaseWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/release.yml'), 'utf8');
    const workflows = await readWorkflowContents(root);
    const manifest = JSON.parse(await readFile(resolve(process.cwd(), 'security/ci-actions.json'), 'utf8')) as unknown;

    expect(validateCiActionsManifest(manifest, workflows).actions).toHaveLength(6);
    for (const workflow of [buildWorkflow, releaseWorkflow]) expect(workflow).toContain('persist-credentials: false');

    expect(buildWorkflow).toContain("if: github.event_name == 'pull_request'");
    expect(buildWorkflow).toContain('pull-requests: read');
    expect(buildWorkflow).toContain('fail-on-severity: high');
    expect(buildWorkflow).toContain('needs: [quality, java-handoff]');
    expect(buildWorkflow).toContain('name: tested-dist');
    expect(buildWorkflow).toContain('if: always()');
    expect(buildWorkflow).toContain('if-no-files-found: warn');
    expect(releaseWorkflow).toContain('needs: [quality, java-handoff]');
    expect(releaseWorkflow).toContain('name: tested-dist');
    expect(releaseWorkflow).toContain('name: dependency-evidence');
    expect(releaseWorkflow).toContain('build/dependency-evidence');
    expect(releaseWorkflow).toContain('Download exact dependency evidence');
  });

  it('publishes only after verifying the original artifacts and attesting the archive', async () => {
    const workflow = await loadWorkflow('.github/workflows/release.yml');
    const release = requiredJob(workflow, 'release');
    const quality = requiredJob(workflow, 'quality');
    const deployment = requiredJob(workflow, 'browser-deployment');
    const steps = release.steps ?? [];
    expect(release.if).toBeUndefined();
    expect(release['continue-on-error']).toBeUndefined();
    expect(release.needs).toContain('browser-deployment');
    expect(JSON.stringify(release)).not.toMatch(/source_url|SOURCE_URL|browser-plan/);
    for (const step of steps) {
      expect(step.if, `${step.name} uses the default success condition`).toBeUndefined();
      expect(step['continue-on-error'], `${step.name} fails on error`).toBeUndefined();
    }

    const captureInventory = requiredStep(quality, 'Capture tested dist inventory');
    const uploadInventory = requiredStep(quality, 'Upload exact tested dist and inventory');
    expectStepOrder(quality.steps ?? [], captureInventory, uploadInventory);
    expect(uploadInventory.with).toEqual({ name: 'tested-dist', path: expect.stringContaining('build/dist-inventory.json'), 'if-no-files-found': 'error' });
    const smoke = requiredStep(deployment, 'Smoke deployed layouts');
    const continuity = requiredStep(deployment, 'Verify exact dist continuity after smoke');
    expectStepOrder(deployment.steps ?? [], smoke, continuity);

    const releaseGate = requiredStep(release, 'Verify release gate against downloaded dist');
    const prepare = requiredStep(release, 'Prepare release content from tested artifacts');
    const downloads = [
      ['Download exact tested dist and inventory', 'tested-dist', '.', releaseGate],
      ['Download tested bundle graph for browser assertions', 'review-impact', 'build', releaseGate],
      ['Download exact dependency evidence', 'dependency-evidence', 'build/dependency-evidence', prepare],
      ['Download Java dev handoff report', 'java-handoff-dev', 'build/java-handoff', prepare],
      ['Download Java master handoff report', 'java-handoff-master', 'build/java-handoff', prepare]
    ] as const;
    expect(steps.filter(({ uses }) => uses?.startsWith('actions/download-artifact@'))).toHaveLength(downloads.length);
    for (const [stepName, artifactName, path, consumer] of downloads) {
      const download = requiredStep(release, stepName);
      expect(download.uses).toMatch(/^actions\/download-artifact@/);
      expect(download.with).toEqual({ name: artifactName, path });
      expectStepOrder(steps, download, consumer);
    }

    const version = requiredStep(release, 'Validate release version');
    const ancestry = requiredStep(release, 'Verify tag commit is reachable from origin/main');
    const inventory = requiredStep(release, 'Verify downloaded dist inventory');
    const inventoryBefore = requiredStep(release, 'Verify exact dist continuity before packaging');
    const inventoryAfter = requiredStep(release, 'Verify exact dist continuity after packaging');
    const archive = requiredStep(release, 'Create release archive');
    const attest = requiredStep(release, 'Attest release bundle');
    const publish = requiredStep(release, 'Publish GitHub release');
    expect(publish.env?.GH_TOKEN).toBe('${{ github.token }}');
    expect(steps.filter((step) => step.env?.GH_TOKEN)).toEqual([publish]);
    expectStepOrder(steps, version, releaseGate);
    expectStepOrder(steps, ancestry, releaseGate, inventory, inventoryBefore, prepare, inventoryAfter, archive, attest, publish);

    expect(version.id).toBe('version');
    expect(version.run).toContain('version="${GITHUB_REF_NAME#v}"');
    expect(version.run).toContain("require('./package.json').version");
    expect(version.run).toContain('if [[ "$version" != "$package_version" ]]; then');
    expect(ancestry.run?.trim()).toBe('git fetch --no-tags origin main\ngit merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(releaseGate.run).toBe('node scripts/verify-release-gate.mjs --icon-profile free');
    for (const check of [inventory, inventoryBefore, inventoryAfter]) {
      expect(check.run, check.name).toBe('npm run verify:dist -- --check --json --icon-profile free');
    }
    expect(prepare.run).toContain('npm run release:prepare -- --version "${{ steps.version.outputs.version }}"');
    for (const input of ['--dist-inventory build/dist-inventory.json', '--java-dev-report build/java-handoff/dev.json', '--java-master-report build/java-handoff/master.json']) {
      expect(prepare.run).toContain(input);
    }

    const archiveRun = archive.run ?? '';
    const publishRun = publish.run ?? '';
    const verifyArchive = 'node scripts/verify-release-archive.mjs --target "build/${archive}" --json';
    const checksum = 'sha256sum "${archive}" > "${archive}.sha256"';
    expect(archive.id).toBe('archive');
    expect(archiveRun).toContain(verifyArchive);
    expect(archiveRun.indexOf(verifyArchive)).toBeLessThan(archiveRun.indexOf(checksum));
    expect(attest.uses).toMatch(/^actions\/attest-build-provenance@/);
    expect(attest.with).toEqual({ 'subject-path': '${{ steps.archive.outputs.archive }}' });
    expect(publishRun).toContain('git ls-remote origin');
    expect(publishRun.indexOf('git ls-remote origin')).toBeLessThan(publishRun.indexOf('gh release create'));
    expect(publishRun).toContain('"${{ steps.archive.outputs.archive }}#Deployable Nodel Web UI bundle"');
    expect(publishRun).toContain('"${{ steps.archive.outputs.checksum }}#SHA-256 checksum"');

    const releaseCommands = steps.map(({ run }) => run).join('\n');
    expect(releaseCommands).not.toMatch(rebuildOrRewriteInventory);
    expect(releaseCommands).not.toMatch(/npm run (?:verify:dependencies|test:browser|test:deployment:smoke|generate:icons:free)\b|playwright\s+test\b/);
  });

  it('pins one browser and font environment across local and CI execution', async () => {
    const root = resolve(process.cwd());
    const workflows = await readWorkflowContents(root);
    const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const policy = JSON.parse(await readFile(resolve(root, 'browser-test-environment.json'), 'utf8')) as unknown;
    const deploymentSmoke = await readFile(resolve(root, 'scripts/run-deployment-smoke.mjs'), 'utf8');
    const fontconfig = await readFile(resolve(root, 'e2e/playwright-fontconfig.conf'), 'utf8');
    const architecture = await readFile(resolve(root, 'docs/architecture.md'), 'utf8');

    expect(validateBrowserTestEnvironment(policy, workflows, packageJson.devDependencies['@playwright/test'] ?? '')).toBe(policy);
    expect(packageJson.scripts['test:browser']).toBe('npm run build:preview && npm run test:browser:dist --');
    expect(packageJson.scripts['test:browser:dist']).toBe('node ./scripts/run-browser-tests.mjs');
    expect(packageJson.scripts['test:browser:preflight']).toContain('--preflight-only');
    expect(packageJson.scripts['test:visual-baselines']).toContain('audit-visual-baselines.mjs');
    expect(deploymentSmoke).toContain("['scripts/run-browser-tests.mjs', '--config', 'playwright.deployment.config.ts']");
    expect(fontconfig).toContain('<family>system-ui</family>');
    expect(fontconfig).toContain('<dir>/work/node_modules/dejavu-fonts-ttf/ttf</dir>');
    expect(fontconfig).toContain('<family>DejaVu Sans</family>');
    expect(architecture).toContain('does not install dependencies or rebuild `dist/`');
    expect(architecture).toContain('deliberately limits the wrapper to Linux x64');
  });

  it('rejects malformed, duplicate, missing, stale, mutable, and unapproved CI action trust data', async () => {
    const root = resolve(process.cwd());
    const buildWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/build.yml'), 'utf8');
    const releaseWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/release.yml'), 'utf8');
    const workflows = await readWorkflowContents(root);
    const manifest = JSON.parse(await readFile(resolve(process.cwd(), 'security/ci-actions.json'), 'utf8')) as CiActionManifest;
    const clone = () => structuredClone(manifest);
    expect(workflows).toContain(releaseWorkflow);

    expect(() => validateCiActionsManifest({ ...manifest, schemaVersion: 2 }, workflows)).toThrow(/schema/);
    expect(() => validateCiActionsManifest({ ...manifest, unexpected: true }, workflows)).toThrow(/unexpected fields/);
    expect(() => validateCiActionsManifest({ ...manifest, actions: [...manifest.actions, manifest.actions[0]] }, workflows)).toThrow(/Duplicate/);
    expect(() => validateCiActionsManifest({ ...manifest, actions: manifest.actions.slice(1) }, workflows)).toThrow(/Missing CI action approval/);
    const malformedEntry = clone();
    malformedEntry.actions[0] = { ...malformedEntry.actions[0], unexpected: true } as CiActionManifestEntry;
    expect(() => validateCiActionsManifest(malformedEntry, workflows)).toThrow(/entry has unexpected fields/);
    const invalidVersion = clone();
    invalidVersion.actions[0]!.version = '4.1.1';
    expect(() => validateCiActionsManifest(invalidVersion, workflows)).toThrow(/version is invalid/);
    const invalidSha = clone();
    invalidSha.actions[0]!.sha = 'not-a-sha';
    expect(() => validateCiActionsManifest(invalidSha, workflows)).toThrow(/SHA is invalid/);
    const duplicateSha = clone();
    duplicateSha.actions.splice(1, 0, { name: 'actions/cache', version: 'v1.0.0', sha: duplicateSha.actions[0]!.sha });
    expect(() => validateCiActionsManifest(duplicateSha, workflows)).toThrow(/Duplicate CI action SHA/);
    const stale = clone();
    stale.actions.splice(1, 0, { name: 'actions/cache', version: 'v1.0.0', sha: '1'.repeat(40) });
    expect(() => validateCiActionsManifest(stale, workflows)).toThrow(/Unused CI action approval/);

    const mutable = buildWorkflow.replace(/actions\/checkout@[0-9a-f]{40}/, 'actions/checkout@main');
    expect(() => validateCiActionsManifest(clone(), workflows.map((workflow) => workflow === buildWorkflow ? mutable : workflow))).toThrow(/Mutable or malformed/);
    const unapproved = buildWorkflow.replace(/actions\/checkout@[0-9a-f]{40}/, `third-party/checkout@${'2'.repeat(40)}`);
    expect(() => validateCiActionsManifest(clone(), workflows.map((workflow) => workflow === buildWorkflow ? unapproved : workflow))).toThrow(/Unapproved action owner/);
    const wrongVersion = buildWorkflow.replace(/actions\/checkout@([0-9a-f]{40}) # v\d+\.\d+\.\d+/, 'actions/checkout@$1 # v0.0.0');
    expect(() => validateCiActionsManifest(clone(), workflows.map((workflow) => workflow === buildWorkflow ? wrongVersion : workflow))).toThrow(/approval mismatch/);

    const temporaryRoot = await mkdtemp(join(tmpdir(), 'nodel-ci-workflows-'));
    try {
      const workflowDirectory = resolve(temporaryRoot, '.github/workflows');
      const futureWorkflowPath = resolve(workflowDirectory, 'future.yaml');
      await mkdir(workflowDirectory, { recursive: true });
      await writeFile(resolve(workflowDirectory, 'build.yml'), buildWorkflow);
      await writeFile(resolve(workflowDirectory, 'release.yml'), releaseWorkflow);
      const expectDiscoveredWorkflowFailure = async (content: string, message: RegExp) => {
        await writeFile(futureWorkflowPath, content);
        const discoveredWorkflows = await readWorkflowContents(temporaryRoot);
        expect(discoveredWorkflows).toHaveLength(3);
        expect(() => validateCiActionsManifest(clone(), discoveredWorkflows)).toThrow(message);
      };
      await expectDiscoveredWorkflowFailure('  uses: actions/checkout@main # v7.0.1', /Mutable or malformed/);
      await expectDiscoveredWorkflowFailure('  uses: third-party/future@2222222222222222222222222222222222222222 # v1.0.0', /Unapproved action owner/);
      const checkout = manifest.actions.find((entry) => entry.name === 'actions/checkout');
      if (!checkout) throw new Error('Checkout approval is missing');
      await expectDiscoveredWorkflowFailure(`  uses: actions/checkout@${checkout.sha} # v0.0.0`, /approval mismatch/);
      await writeFile(futureWorkflowPath, '  run: npm run test:browser:dist');
      const browserWorkflows = await readWorkflowContents(temporaryRoot);
      const browserPolicy = JSON.parse(await readFile(resolve(root, 'browser-test-environment.json'), 'utf8'));
      const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as {
        devDependencies: Record<string, string>;
      };
      expect(() => validateBrowserTestEnvironment(
        browserPolicy,
        browserWorkflows,
        packageJson.devDependencies['@playwright/test'] ?? ''
      )).toThrow(/preflight/);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('keeps the Node.js/npm toolchain contract aligned across metadata, CI, and current guidance', async () => {
    const root = resolve(process.cwd());
    const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as {
      engines: { node: string; npm: string };
      packageManager: string;
      devEngines: {
        runtime: { name: string; version: string; onFail: string };
        packageManager: { name: string; version: string; onFail: string };
      };
      devDependencies: Record<string, string>;
    };
    const packageLock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8')) as {
      packages: {
        '': { engines: { node: string; npm: string }; devDependencies: Record<string, string> };
        'node_modules/@types/node': { version: string };
      };
    };
    const nodeVersion = (await readFile(resolve(root, '.nvmrc'), 'utf8')).trim();
    const npmrc = (await readFile(resolve(root, '.npmrc'), 'utf8')).trim();
    const [buildWorkflow, releaseWorkflow, readme, handoff, notes] = await Promise.all([
      readFile(resolve(root, '.github/workflows/build.yml'), 'utf8'),
      readFile(resolve(root, '.github/workflows/release.yml'), 'utf8'),
      readFile(resolve(root, 'README.md'), 'utf8'),
      readFile(resolve(root, 'docs/release-handoff.md'), 'utf8'),
      readFile(resolve(root, 'RELEASE_NOTES.md'), 'utf8')
    ]);

    expect(nodeVersion).toBe('24.15.0');
    expect(packageJson.engines).toEqual({ node: '>=24.15 <25', npm: '>=11.12 <12' });
    expect(packageJson.packageManager).toBe('npm@11.12.1');
    expect(packageJson.devEngines).toEqual({
      runtime: { name: 'node', version: '24.15.0', onFail: 'error' },
      packageManager: { name: 'npm', version: '11.12.1', onFail: 'error' }
    });
    expect(packageJson.devDependencies['@types/node']).toBe('^24.19.5');
    expect(packageLock.packages[''].engines).toEqual(packageJson.engines);
    expect(packageLock.packages[''].devDependencies['@types/node']).toBe('^24.19.5');
    expect(packageLock.packages['node_modules/@types/node'].version).toBe('24.19.5');
    expect(npmrc).toBe('engine-strict=true');

    for (const [workflow, expectedNpmCiSteps] of [[buildWorkflow, 3], [releaseWorkflow, 4]] as const) {
      expect(workflow).not.toContain('node-version: 20.12.0');
      expect(workflow.match(/node-version-file: \.nvmrc/g)?.length ?? 0).toBeGreaterThan(0);
      const npmCiSteps = workflow.match(/- name: Pin and verify Node\.js\/npm, then install dependencies[\s\S]*?\n {10}npm ci/g) ?? [];
      expect(npmCiSteps).toHaveLength(expectedNpmCiSteps);
      for (const step of npmCiSteps) {
        expect(step).toContain('working-directory: ${{ runner.temp }}');
        expect(step).toContain('npm install --global --prefix "$npm_prefix" "npm@${npm_version}"');
        expect(step).toContain('export PATH="${npm_prefix}/bin:${PATH}"');
        expect(step).toContain('"${npm_prefix}/bin" >> "$GITHUB_PATH"');
        expect(step).toContain("require('${GITHUB_WORKSPACE}/package.json').packageManager");
        expect(step).toContain('node --version');
        expect(step).toContain('npm --version');
        expect(step).toContain('test "$actual_node" = "v${expected_node}"');
        expect(step).toContain('test "$actual_npm" = "$npm_version"');
        expect(step.indexOf('export PATH=')).toBeLessThan(step.indexOf('actual_npm="$(npm --version)"'));
        expect(step.indexOf('actual_npm="$(npm --version)"')).toBeLessThan(step.indexOf('npm ci'));
      }
      expect(workflow.match(/npm ci/g)).toHaveLength(expectedNpmCiSteps);
      expect(workflow.match(/npm install --global --prefix/g)).toHaveLength(expectedNpmCiSteps);
    }
    expect(buildWorkflow).toContain('node-version-file: webui/.nvmrc');
    expect(releaseWorkflow).toContain('node-version-file: webui/.nvmrc');
    expect(buildWorkflow).toContain('cache-dependency-path: webui/package-lock.json');
    expect(releaseWorkflow).toContain('cache-dependency-path: webui/package-lock.json');
    expect(readme).toContain('Node.js `24.15.0`');
    expect(readme).toContain('npm `11.12.1`');
    expect(handoff).toContain('Node.js `24.15.0` and npm `11.12.1`');
    expect(notes).toContain('Node.js `24.15.0` and npm `11.12.1`');
    expect(notes).toContain('## 0.1.2');
    expect(notes.slice(notes.indexOf('## 0.1.2'))).toContain('Node.js `>=20.12` in the Node 20 release line');
  });

  it('defines bounded monthly Dependabot groups', async () => {
    const dependabot = await readFile(resolve(process.cwd(), '.github/dependabot.yml'), 'utf8');
    const policy = dependabot.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    const block = (source: string, start: RegExp, end: RegExp) => {
      const startIndex = source.search(start);
      if (startIndex < 0) throw new Error('Dependabot block start is missing');
      const endIndex = source.slice(startIndex + 1).search(end);
      if (endIndex < 0) throw new Error('Dependabot block end is missing');
      return source.slice(startIndex, startIndex + 1 + endIndex);
    };
    const npm = block(policy, /^\s{2}- package-ecosystem: npm/m, /^\s{2}- package-ecosystem: /m);
    const actionsStart = policy.search(/^\s{2}- package-ecosystem: github-actions/m);
    if (actionsStart < 0) throw new Error('GitHub Actions Dependabot block is missing');
    const actions = policy.slice(actionsStart).trimEnd();
    const allow = block(npm, /^\s{4}allow:/m, /^\s{4}groups:/m);
    const production = block(npm, /^\s{6}npm-production:/m, /^\s{6}npm-development:/m);
    const developmentStart = npm.search(/^\s{6}npm-development:/m);
    if (developmentStart < 0) throw new Error('npm development group is missing');
    const development = npm.slice(developmentStart).trimEnd();

    expect(policy.match(/^version: 2$/gm)).toHaveLength(1);
    expect(policy.match(/^\s{2}- package-ecosystem:/gm)).toHaveLength(2);
    expect(policy.match(/^\s{6}interval: monthly$/gm)).toHaveLength(2);
    expect(npm.trimEnd()).toBe([
      '  - package-ecosystem: npm',
      '    directory: /',
      '    schedule:',
      '      interval: monthly',
      '    open-pull-requests-limit: 5',
      '    allow:',
      "      - dependency-name: '*'",
      '        update-types:',
      '          - version-update:semver-minor',
      '          - version-update:semver-patch',
      '    groups:',
      '      npm-production:',
      '        applies-to: version-updates',
      '        dependency-type: production',
      '        update-types:',
      '          - minor',
      '          - patch',
      '        exclude-patterns:',
      '          - jquery',
      '          - jsviews',
      '      npm-development:',
      '        applies-to: version-updates',
      '        dependency-type: development',
      '        update-types:',
      '          - minor',
      '          - patch',
      '        exclude-patterns:',
      "          - '@lezer/markdown'",
      "          - '@playwright/test'"
    ].join('\n'));
    expect(allow.trim()).toBe([
      'allow:',
      "      - dependency-name: '*'",
      '        update-types:',
      '          - version-update:semver-minor',
      '          - version-update:semver-patch'
    ].join('\n'));
    expect(production.trim()).toBe([
      'npm-production:',
      '        applies-to: version-updates',
      '        dependency-type: production',
      '        update-types:',
      '          - minor',
      '          - patch',
      '        exclude-patterns:',
      '          - jquery',
      '          - jsviews'
    ].join('\n'));
    expect(development.trim()).toBe([
      'npm-development:',
      '        applies-to: version-updates',
      '        dependency-type: development',
      '        update-types:',
      '          - minor',
      '          - patch',
      '        exclude-patterns:',
      "          - '@lezer/markdown'",
      "          - '@playwright/test'"
    ].join('\n'));
    expect(actions).toBe([
      '  - package-ecosystem: github-actions',
      '    directory: /',
      '    schedule:',
      '      interval: monthly',
      '    open-pull-requests-limit: 3',
      '    groups:',
      '      github-actions:',
      '        applies-to: version-updates',
      '        patterns:',
      "          - '*'"
    ].join('\n'));
    expect(npm).toContain('open-pull-requests-limit: 5');
    expect(npm).not.toContain('semver-major');
    for (const issue of ['#7', '#8', '#9', '#10', '#11']) expect(dependabot).toContain(issue);
    expect(policy).not.toMatch(/^\s*ignore:/m);
  });

  it('pins the Stage 11 production handoff boundary and evidence', async () => {
    const handoff = await readFile(resolve(process.cwd(), 'docs/release-handoff.md'), 'utf8');
    const readme = await readFile(resolve(process.cwd(), 'README.md'), 'utf8');
    const notes = await readFile(resolve(process.cwd(), 'RELEASE_NOTES.md'), 'utf8');
    const architecture = await readFile(resolve(process.cwd(), 'docs/architecture.md'), 'utf8');
    const readmeRehearsal = sectionBetween(readme, 'For a local release rehearsal', '## License');
    const handoffRehearsal = sectionBetween(handoff, '## Local Nonpublishable Rehearsal', '## Commands and Interfaces');

    expect(handoff).toContain('There is no production installer in this repository');
    expect(readme).not.toContain('Production deployment defaults');
    expect(readme).not.toContain('npm run deploy\n');
    expect(handoff).toContain('preserve all V1 files by default');
    expect(handoff).toContain('index.htm');
    expect(handoff).toContain('requires recorded approval');
    expect(handoff).toContain('hashed artifact inventory');
    expect(handoff).toContain('npm run verify:java-handoff');
    expect(handoff).toContain('expected-branch dev');
    expect(handoff).toContain('expected-branch master');
    expect(handoff).toContain('SHA-256 checksum');
    expect(handoff).toContain('provenance/attestation');
    expect(handoff).toContain('approval identities, timestamps');
    expect(handoff).toContain('reinstall the previous verified Java artifact');
    expect(handoff).toContain('Do not manually delete random `v2` chunks');
    expect(notes).toContain('## 0.1.2');
    expect(notes).toContain('future integration step');
    expect(notes).toContain('production handoff runbook');
    expect(architecture).toContain('no production installer');
    expect(architecture).toContain('preserve V1 by default');
    expect(readmeRehearsal).toContain('npm run verify:dependencies');
    expect(readmeRehearsal.indexOf('npm run build')).toBeLessThan(readmeRehearsal.indexOf('npm run verify:dependencies'));
    expect(readmeRehearsal.indexOf('npm run verify:dependencies')).toBeLessThan(readmeRehearsal.indexOf('npm run release:prepare'));
    expect(handoffRehearsal).toContain('npm run verify:dependencies');
    expect(handoffRehearsal.indexOf('npm ci')).toBeLessThan(handoffRehearsal.indexOf('npm run verify:dependencies'));
    expect(handoffRehearsal.indexOf('npm run build')).toBeLessThan(handoffRehearsal.indexOf('npm run verify:dependencies'));
    expect(handoffRehearsal.indexOf('npm run verify:dependencies')).toBeLessThan(handoffRehearsal.indexOf('npm run release:prepare'));
  });

  it('pins Stage 11 package commands, evidence, smoke, and release security gates', async () => {
    const packageJson = JSON.parse(await readFile(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const buildWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/build.yml'), 'utf8');
    const releaseWorkflow = await readFile(resolve(process.cwd(), '.github/workflows/release.yml'), 'utf8');

    expect(packageJson.scripts.deploy).toBeUndefined();
    expect(packageJson.scripts['deploy:catalog']).toBeUndefined();
    expect(packageJson.scripts['deploy:preview']).toContain('deploy-preview');
    expect(packageJson.scripts['deploy:catalog:preview']).toContain('deploy-catalog-preview');
    expect(packageJson.scripts['deploy:test']).toContain('--java-checkout ../nodel');
    expect(packageJson.scripts['deploy:test']).toContain('--expected-java-branch dev');
    expect(packageJson.scripts['deploy:test']).toContain('./build/stage11-host/custom/content');
    expect(packageJson.scripts['deploy:test']).not.toContain('/opt');
    expect(packageJson.scripts['deploy:catalog:test']).toContain('./build/stage11-host/nodes/Nodel Components Catalog/content');
    expect(packageJson.scripts['deploy:catalog:test']).toContain('--support-root');
    expect(packageJson.scripts['deploy:catalog:preview']).toContain('--support-root');
    expect(packageJson.scripts['verify:java-handoff']).toContain('verify-java-handoff.mjs');
    expect(packageJson.scripts['test:browser']).toBe('npm run build:preview && npm run test:browser:dist --');
    expect(packageJson.scripts['test:browser:dist']).toBe('node ./scripts/run-browser-tests.mjs');
    expect(packageJson.scripts['test:deployment:smoke']).toBe('node ./scripts/run-deployment-smoke.mjs');
    expect(packageJson.scripts['verify:dist']).toBe('node ./scripts/verify-deployment-inventory.mjs');
    expect(packageJson.scripts['release:prepare']).toBe('node ./scripts/prepare-release.mjs');
    expect(packageJson.scripts['release:build']).toBe('npm run build && npm run verify:dependencies && npm run release:prepare');

    for (const workflow of [buildWorkflow, releaseWorkflow]) {
      expect(workflow).toContain('java-handoff');
      expect(workflow).toContain('java-branch: [dev, master]');
      expect(workflow).toContain('--expected-branch "${{ matrix.java-branch }}"');
      expect(workflow).toContain('--output "build/java-handoff/${{ matrix.java-branch }}.json"');
      expect(workflow).toContain('Upload Java handoff report');
      expect(workflow).toContain('persist-credentials: false');
      expect(workflow).toContain('manifest and collision compatibility');
      expect(workflow).not.toContain('/opt');
    }
    expect(buildWorkflow).toContain('cache-dependency-path: webui/package-lock.json');
    expect(buildWorkflow).toContain('needs: [quality, java-handoff]');
    expect(releaseWorkflow).toContain('needs: [quality, java-handoff]');
    expect(releaseWorkflow).toContain('environment: production-release');
    expect(releaseWorkflow).toContain('contents: read');
    expect(releaseWorkflow).toContain('contents: write');
    expect(releaseWorkflow).toContain('id-token: write');
    expect(releaseWorkflow).toContain('attestations: write');
    expect(releaseWorkflow).toContain('git fetch --no-tags origin main');
    expect(releaseWorkflow).toContain('Verify tag commit is reachable from origin/main');
    expect(releaseWorkflow).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(releaseWorkflow).toContain('Download Java dev handoff report');
    expect(releaseWorkflow).toContain('Download Java master handoff report');
    expect(releaseWorkflow).toContain('npm run release:prepare --');
    expect(releaseWorkflow).toContain('--commit "$GITHUB_SHA"');
    expect(releaseWorkflow).toContain('--branch main');
    expect(releaseWorkflow).toContain('--tag "$GITHUB_REF_NAME"');
    expect(releaseWorkflow).toContain('--repository "${{ github.repository }}"');
    expect(releaseWorkflow).toContain('--source-date-epoch');
    expect(releaseWorkflow).toContain('--dist-inventory build/dist-inventory.json');
    expect(releaseWorkflow).toContain('--java-dev-report build/java-handoff/dev.json');
    expect(releaseWorkflow).toContain('--java-master-report build/java-handoff/master.json');
    expect(releaseWorkflow).toContain('--ci-run-url "https://github.com/${{ github.repository }}/actions/runs/${{ github.run_id }}"');
    expect(releaseWorkflow).toContain('--approval-environment production-release');
    expect(releaseWorkflow).toContain('node scripts/verify-release-archive.mjs --target "build/${archive}" --json');
    expect(releaseWorkflow.indexOf('verify-release-archive.mjs')).toBeLessThan(releaseWorkflow.indexOf('sha256sum'));
    const deploymentSmoke = await readFile(resolve(process.cwd(), 'scripts/run-deployment-smoke.mjs'), 'utf8');
    const deploymentSpec = await readFile(resolve(process.cwd(), 'e2e/deployment/deployment-smoke.spec.ts'), 'utf8');
    expect(deploymentSmoke).toContain('build/deploy-preview');
    expect(deploymentSmoke).toContain('build/stage11-host/custom/content');
    expect(deploymentSmoke).toContain('assertProjectBuildTarget');
    expect(deploymentSmoke).toContain('valid ${markerName} marker');
    expect(deploymentSpec).toContain("const pages = ['index.htm', 'nodes.html', 'nodel.html', 'toolkit.html', 'components.html']");
    expect(deploymentSpec).toContain('data-nodel-runtime="memory"');
    expect(deploymentSpec).toContain('offline-mode="overlay"');
  });

  it('documents schema 6 dependency evidence and icon catalogue release descriptors', async () => {
    const handoff = await readFile(resolve(process.cwd(), 'docs/release-handoff.md'), 'utf8');
    const architecture = await readFile(resolve(process.cwd(), 'docs/architecture.md'), 'utf8');
    const notes = await readFile(resolve(process.cwd(), 'RELEASE_NOTES.md'), 'utf8');

    expect(handoff.indexOf('npm run verify:java-handoff')).toBeLessThan(handoff.indexOf('node scripts/deploy.mjs --java-checkout ../nodel-dev'));
    expect(handoff).not.toContain('npm run deploy:test --');
    expect(handoff).toContain('schema 6');
    expect(handoff).toContain('v2/nodel-components.json');
    expect(handoff).toContain('dist-inventory');
    expect(handoff).toContain('canonical\n`dist` inventory SHA-256 digest');
    expect(handoff).toContain('java-handoff/dev.json');
    expect(handoff).toContain('exact V1\nhashed file inventory');
    expect(handoff).toContain('best-effort recoverable two-rename');
    expect(handoff).not.toContain('atomic staged replacement');
    expect(handoff).toContain('does not claim\nbit-for-bit reproducible ZIP bytes');
    expect(handoff).toContain('does not claim protection from a malicious same-user process');
    expect(handoff).toContain('`iconCatalogue`');
    expect(handoff).toContain('between final filesystem syscall boundaries');
    expect(handoff).toContain('Approval identities and timestamps remain evidence');
    expect(handoff).toContain('## Local Nonpublishable Rehearsal');
    expect(handoff).toContain('--java-checkout ../nodel-dev --expected-branch dev --output build/java-handoff/dev.json');
    expect(handoff).toContain('--java-checkout ../nodel-master --expected-branch master --output build/java-handoff/master.json');
    expect(handoff).toContain('--java-checkout ../nodel-dev --expected-java-branch dev --target build/stage11-host/custom/content');
    expect(handoff).toContain('--dist-inventory build/dist-inventory.json --java-dev-report build/java-handoff/dev.json --java-master-report build/java-handoff/master.json');
    expect(handoff).toContain('intentionally nonpublishable');
    expect(handoff).toContain('production-release` environment provenance');
    expect(architecture).toContain('schema is version 6');
    expect(architecture).toContain('verify:dist');
    expect(architecture).toContain('no `--support-subdir` deployment option');
    expect(architecture).toContain('test:deployment:smoke');
    expect(notes).toContain('best-effort recoverable two-rename');
    expect(notes).toContain('schema 6');
    expect(notes).toContain('v2/nodel-components.json');
    expect(notes).toContain('Free `iconCatalogue`');
    expect(await readFile(resolve(process.cwd(), 'README.md'), 'utf8')).toContain('schema 6 `release.json`');
  });
});

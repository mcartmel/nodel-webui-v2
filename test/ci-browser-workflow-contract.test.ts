// @vitest-environment node

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  'timeout-minutes'?: number;
  'continue-on-error'?: boolean | string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}

interface BrowserGroup {
  group: string;
  projectFlags: string;
}

interface WorkflowJob {
  if?: string;
  needs?: string[];
  environment?: string | { name: string; url?: string };
  permissions?: Record<string, string> | 'read-all' | 'write-all';
  'timeout-minutes'?: number;
  'continue-on-error'?: boolean | string;
  strategy?: {
    'fail-fast'?: boolean;
    matrix?: { include?: BrowserGroup[] };
  };
  steps?: WorkflowStep[];
}

interface Workflow {
  permissions?: Record<string, string>;
  jobs: Record<string, WorkflowJob | undefined>;
}

const workflowPaths = ['.github/workflows/build.yml', '.github/workflows/release.yml'];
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

const browserCommands = [
  /\bnpm\s+run(?:-script)?\s+(["']?)test:browser(?::dist)?\1(?=$|[\s;&|()<>])/g,
  /playwright\s+test/g,
  // The direct runner exits after preflight only if this is its sole argument.
  /\bnode\s+(["']?)(?:\.\/)?scripts\/run-browser-tests\.mjs\1(?=$|[\s;&|()<>])(?![ \t]+(["']?)--preflight-only\2(?:[ \t]*(?:$|[\r\n;&|()<>])|[ \t]+#))/g
];
const smokeCommands = [
  /\bnpm\s+run(?:-script)?\s+(["']?)test:deployment:smoke\1(?=$|[\s;&|()<>])/g,
  /\bnode\s+(["']?)(?:\.\/)?scripts\/run-deployment-smoke\.mjs\1(?=$|[\s;&|()<>])/g
];
const inventoryWriteCommands = [/\bnpm\s+run(?:-script)?\s+(["']?)verify:dist\1[ \t]+--(?=[ \t])[^\r\n;&|()<>]*?[ \t]+(["']?)--write\2(?=$|[\s;&|()<>])/g];

function findInvocations(workflow: Workflow, commands: RegExp[]) {
  return Object.entries(workflow.jobs).flatMap(([jobName, job]) => (job?.steps ?? []).flatMap((step) => {
    const run = step.run?.replace(/\\\r?\n/g, '') ?? '';
    return commands.flatMap((command) => Array.from(run.matchAll(command), () => ({ jobName, step })));
  }));
}

describe('CI browser matrix workflow contract', () => {
  it('counts browser aliases and direct invocations but ignores preflight-only commands', () => {
    const preflight = { run: [
      'npm run test:browser:preflight',
      'node ./scripts/run-browser-tests.mjs --preflight-only',
      'node scripts/run-browser-tests.mjs "--preflight-only" # check only'
    ].join('\n') };
    const browserRun = 'npm run test:browser:dist -- --project=chromium-light-desktop';
    const runner = { run: browserRun };
    const workflow = { jobs: { 'browser-tests': { steps: [preflight, runner] } } };
    const invocation = { jobName: 'browser-tests', step: runner };
    expect(findInvocations(workflow, browserCommands)).toEqual([invocation]);

    for (const extra of [
      'npm run test:browser',
      'node ./scripts/run-browser-tests.mjs',
      'node scripts/run-browser-tests.mjs --project=chromium-light-desktop',
      'node scripts/run-browser-tests.mjs --preflight-only --project=chromium-light-desktop'
    ]) {
      runner.run = `${browserRun}\n${extra}`;
      expect(findInvocations(workflow, browserCommands), extra).toEqual([invocation, invocation]);
    }
  });

  it('counts duplicate smoke commands within a single step', () => {
    const smokeRun = 'npm run test:deployment:smoke';
    const smoke = { run: smokeRun };
    const workflow = { jobs: { 'browser-deployment': { steps: [smoke] } } };
    const invocation = { jobName: 'browser-deployment', step: smoke };
    expect(findInvocations(workflow, smokeCommands)).toEqual([invocation]);

    for (const extra of [smokeRun, 'node ./scripts/run-deployment-smoke.mjs', 'node scripts/run-deployment-smoke.mjs']) {
      smoke.run = `${smokeRun} && ${extra}`;
      expect(findInvocations(workflow, smokeCommands), extra).toEqual([invocation, invocation]);
    }
  });

  it('distinguishes an inventory rewrite from a read-only smoke check', () => {
    const check = { run: 'npm run verify:dist -- --check --json' };
    const write = { run: 'npm run verify:dist -- --json --write' };
    const workflow = { jobs: { 'browser-deployment': { steps: [check, write] } } };
    expect(findInvocations(workflow, inventoryWriteCommands)).toEqual([{ jobName: 'browser-deployment', step: write }]);
  });

  it.each(workflowPaths)('%s partitions all configured projects into three exact CLI groups', async (path) => {
    const workflow = await loadWorkflow(path);
    const config = await readFile('playwright.config.ts', 'utf8');
    const configuredProjects = [...config.matchAll(/name:\s*'([^']+)'/g)].map((match) => match[1]!);
    const browserJob = requiredJob(workflow, 'browser-tests');
    const groups = browserJob.strategy?.matrix?.include ?? [];
    const groupedProjects = groups.flatMap((group) => {
      const flags = group.projectFlags.match(/--project=[\w-]+/g) ?? [];
      expect(group.projectFlags.replace(/--project=[\w-]+/g, '').trim(), `${group.group} has only project flags`).toBe('');
      return flags.map((flag) => flag.slice('--project='.length));
    });

    expect(groups.map(({ group }) => group)).toEqual([
      'chromium-desktop',
      'chromium-mobile-accessibility',
      'firefox-webkit'
    ]);
    expect(groups.map(({ group, projectFlags }) => [group, projectFlags.match(/--project=[\w-]+/g)?.map((flag) => flag.slice('--project='.length))])).toEqual([
      ['chromium-desktop', ['chromium-light-desktop', 'chromium-dark-desktop']],
      ['chromium-mobile-accessibility', ['chromium-light-mobile', 'chromium-dark-mobile', 'chromium-forced-colors']],
      ['firefox-webkit', ['firefox-light-desktop', 'webkit-light-desktop']]
    ]);
    expect(configuredProjects).toHaveLength(7);
    expect(new Set(configuredProjects).size).toBe(7);
    expect([...groupedProjects].sort()).toEqual([...configuredProjects].sort());
    expect(new Set(groupedProjects).size).toBe(7);
    expect(browserJob.needs).toEqual(['quality', 'java-handoff']);
    expect(browserJob.if).toBeUndefined();
    expect(browserJob['continue-on-error']).toBeUndefined();
    expect(browserJob.strategy?.['fail-fast']).toBe(false);
    expect(browserJob['timeout-minutes']).toBe(95);

    const steps = browserJob.steps ?? [];
    const testedDist = requiredStep(browserJob, 'Download exact tested dist and inventory');
    const bundleGraph = requiredStep(browserJob, 'Download tested bundle graph for browser assertions');
    const releaseGate = requiredStep(browserJob, 'Verify release gate against downloaded dist');
    const inventoryBefore = requiredStep(browserJob, 'Verify downloaded dist inventory');
    const runner = requiredStep(browserJob, 'Run assigned browser projects against exact dist');
    const inventoryAfter = requiredStep(browserJob, 'Verify tested dist inventory after browser run');
    expect(testedDist.uses).toContain('actions/download-artifact@');
    expect(testedDist.with).toMatchObject({ name: 'tested-dist', path: '.' });
    expect(bundleGraph.uses).toContain('actions/download-artifact@');
    expect(bundleGraph.with).toMatchObject({ name: 'review-impact', path: 'build' });
    expect(steps.indexOf(testedDist)).toBeLessThan(steps.indexOf(bundleGraph));
    expect(steps.indexOf(bundleGraph)).toBeLessThan(steps.indexOf(releaseGate));
    expect(steps.indexOf(releaseGate)).toBeLessThan(steps.indexOf(inventoryBefore));
    expect(steps.indexOf(inventoryBefore)).toBeLessThan(steps.indexOf(runner));
    expect(steps.indexOf(runner)).toBeLessThan(steps.indexOf(inventoryAfter));
    expect(releaseGate.run).toContain('node scripts/verify-release-gate.mjs --icon-profile free');
    expect(releaseGate.if).toBeUndefined();
    expect(releaseGate['continue-on-error']).toBeUndefined();
    expect(releaseGate.run).not.toContain('--skip-graph');
    expect(inventoryBefore.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(inventoryBefore.if).toBeUndefined();
    expect(inventoryBefore['continue-on-error']).toBeUndefined();
    expect(inventoryAfter.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(inventoryAfter['continue-on-error']).toBeUndefined();
    expect(inventoryAfter.if).toBe("${{ always() && steps.tested-dist.outcome == 'success' }}");

    expect(runner.run).toContain('npm run test:browser:dist --');
    expect(runner.run).toContain('tee "build/playwright/${{ matrix.group }}/browser-run.log"');
    expect(runner.run).toContain('--workers=1');
    expect(runner.run).toContain('--retries=2');
    expect(runner.run).toContain('--global-timeout=2100000');
    expect(runner.run).toContain('--output=build/playwright/${{ matrix.group }}/test-results');
    expect(runner.run).toContain('${{ matrix.projectFlags }}');
    expect(runner.run).toContain('set -o pipefail');
    expect(runner.if).toBeUndefined();
    expect(runner['continue-on-error']).toBeUndefined();
    expect(runner['timeout-minutes']).toBe(45);
    expect(findInvocations(workflow, browserCommands)).toEqual([{ jobName: 'browser-tests', step: runner }]);
    expect(steps.some(({ run }) => /npm run build(?::preview)?\b|vite build/.test(run ?? ''))).toBe(false);
    const setupMinutes = steps.slice(0, steps.indexOf(runner)).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0);
    const afterRunnerMinutes = steps.slice(steps.indexOf(runner) + 1).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0);
    expect(setupMinutes).toBeLessThanOrEqual(31);
    expect(afterRunnerMinutes).toBeLessThanOrEqual(13);
    expect(setupMinutes + 45 + afterRunnerMinutes).toBeLessThan(browserJob['timeout-minutes'] ?? 0);
    expect(2_100_000).toBeLessThan(45 * 60_000);

    const upload = requiredStep(browserJob, 'Upload group-specific Playwright reports and traces');
    expect(upload.if).toBe('${{ failure() }}');
    expect(upload.with?.name).toBe('playwright-${{ matrix.group }}');
    expect(upload.with?.path).toContain('playwright-report/');
    expect(upload.with?.path).toContain('build/playwright/${{ matrix.group }}/');
    expect(upload.with?.path).toContain('**/.playwright-artifacts*/**');
    expect(upload.with?.['include-hidden-files']).toBe(true);
  });

  it.each(workflowPaths)('%s runs one guarded deployment smoke and protects publication', async (path) => {
    const workflow = await loadWorkflow(path);
    const deployment = requiredJob(workflow, 'browser-deployment');
    const deploymentSteps = deployment.steps ?? [];
    expect(deployment.needs).toEqual(['quality', 'java-handoff', 'browser-tests']);
    expect(deployment.if).toBe('${{ always() }}');
    expect(deployment['continue-on-error']).toBeUndefined();

    const prerequisiteGate = requiredStep(deployment, 'Require successful prerequisites');
    const checkout = requiredStep(deployment, 'Checkout source for deployment smoke scripts');
    expect(deploymentSteps[0]).toBe(prerequisiteGate);
    expect(prerequisiteGate.if).toBeUndefined();
    expect(prerequisiteGate['continue-on-error']).toBeUndefined();
    expect(prerequisiteGate.env).toEqual({
      QUALITY_RESULT: '${{ needs.quality.result }}',
      JAVA_HANDOFF_RESULT: '${{ needs.java-handoff.result }}',
      BROWSER_TESTS_RESULT: '${{ needs.browser-tests.result }}'
    });
    expect(prerequisiteGate.run).toContain('"$QUALITY_RESULT" != success');
    expect(prerequisiteGate.run).toContain('"$JAVA_HANDOFF_RESULT" != success');
    expect(prerequisiteGate.run).toContain('"$BROWSER_TESTS_RESULT" != success');
    expect(prerequisiteGate.run).toContain('exit 1');
    expect(deploymentSteps.indexOf(prerequisiteGate)).toBeLessThan(deploymentSteps.indexOf(checkout));

    const testedDist = requiredStep(deployment, 'Download exact tested dist and inventory');
    const bundleGraph = requiredStep(deployment, 'Download tested bundle graph for deployment smoke');
    const releaseGate = requiredStep(deployment, 'Verify release gate and downloaded dist inventory');
    const roots = requiredStep(deployment, 'Create deployment smoke roots from downloaded dist');
    const smoke = requiredStep(deployment, 'Smoke deployed layouts');
    const smokeUpload = requiredStep(deployment, 'Upload deployment smoke failure evidence');
    const continuity = requiredStep(deployment, 'Verify exact dist continuity after smoke');
    expect(testedDist.with).toMatchObject({ name: 'tested-dist', path: '.' });
    expect(bundleGraph.uses).toContain('actions/download-artifact@');
    expect(bundleGraph.with).toMatchObject({ name: 'review-impact', path: 'build' });
    expect(deploymentSteps.indexOf(checkout)).toBeLessThan(deploymentSteps.indexOf(testedDist));
    expect(deploymentSteps.indexOf(testedDist)).toBeLessThan(deploymentSteps.indexOf(bundleGraph));
    expect(deploymentSteps.indexOf(bundleGraph)).toBeLessThan(deploymentSteps.indexOf(releaseGate));
    expect(releaseGate.run).toContain('node scripts/verify-release-gate.mjs --icon-profile free');
    expect(releaseGate.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(releaseGate.if).toBeUndefined();
    expect(releaseGate['continue-on-error']).toBeUndefined();
    expect(releaseGate.run).not.toContain('--skip-graph');
    expect(deploymentSteps.indexOf(releaseGate)).toBeLessThan(deploymentSteps.indexOf(roots));
    expect(deploymentSteps.indexOf(roots)).toBeLessThan(deploymentSteps.indexOf(smoke));
    expect(deploymentSteps.indexOf(smoke)).toBeLessThan(deploymentSteps.indexOf(smokeUpload));
    expect(deploymentSteps.indexOf(smokeUpload)).toBeLessThan(deploymentSteps.indexOf(continuity));
    expect(roots.run).toContain('./build/deploy-preview');
    expect(roots.run).toContain('./build/stage11-host/custom/content');
    expect(smoke.run).toContain('npm run test:deployment:smoke');
    expect(smoke.if).toBeUndefined();
    expect(smoke['continue-on-error']).toBeUndefined();
    expect(smoke['timeout-minutes']).toBe(20);
    expect(smokeUpload.if).toContain("steps.deployment-smoke.outcome == 'failure'");
    expect(smokeUpload.with?.path).toContain('playwright-report/deployment-smoke/');
    expect(smokeUpload.with?.path).toContain('test-results/deployment-smoke/');
    expect(smokeUpload.with?.path).toContain('**/.playwright-artifacts*/**');
    expect(smokeUpload.with?.['include-hidden-files']).toBe(true);
    expect(deployment['timeout-minutes']).toBe(65);
    expect(findInvocations(workflow, smokeCommands)).toEqual([{ jobName: 'browser-deployment', step: smoke }]);
    expect(findInvocations(workflow, inventoryWriteCommands).filter(({ jobName }) => jobName !== 'quality')).toEqual([]);
    expect(deploymentSteps.some(({ run }) => /npm run build(?::preview)?\b|vite build/.test(run ?? ''))).toBe(false);
    expect(continuity.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(continuity.if).toBeUndefined();
    expect(continuity['continue-on-error']).toBeUndefined();
    const beforeSmoke = deploymentSteps.slice(0, deploymentSteps.indexOf(smoke)).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0);
    const afterSmoke = deploymentSteps.slice(deploymentSteps.indexOf(smokeUpload)).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0);
    expect(beforeSmoke + 20 + afterSmoke).toBeLessThan(deployment['timeout-minutes'] ?? 0);

    const browserJob = requiredJob(workflow, 'browser-tests');
    expect(browserJob.permissions).toBeUndefined();
    expect(deployment.permissions).toBeUndefined();
    expect(browserJob.environment).toBeUndefined();
    expect(deployment.environment).toBeUndefined();

    if (path.endsWith('release.yml')) {
      const release = requiredJob(workflow, 'release');
      expect(release.needs).toEqual(['quality', 'java-handoff', 'browser-tests', 'browser-deployment']);
      expect(release.if).toBeUndefined();
      expect(release.environment).toBe('production-release');
      expect(release['timeout-minutes']).toBe(40);
      expect(release.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
      expect(workflow.permissions).toEqual({ contents: 'read' });
      for (const [jobName, job] of Object.entries(workflow.jobs)) {
        if (jobName === 'release') continue;
        expect(job?.permissions, `${jobName} inherits read-only workflow permissions`).toBeUndefined();
        expect(job?.environment, `${jobName} has no approval environment`).toBeUndefined();
      }
    }
  });

  it('keeps the release and normal-CI browser and smoke jobs in parity', async () => {
    const [build, release] = await Promise.all([
      loadWorkflow('.github/workflows/build.yml'),
      loadWorkflow('.github/workflows/release.yml')
    ]);
    expect(requiredJob(release, 'browser-tests')).toEqual(requiredJob(build, 'browser-tests'));
    expect(requiredJob(release, 'browser-deployment')).toEqual(requiredJob(build, 'browser-deployment'));
  });
});

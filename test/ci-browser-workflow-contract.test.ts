// @vitest-environment node

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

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
  projectFlags?: string;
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
    matrix?: { include?: BrowserGroup[] | string };
  };
  steps?: WorkflowStep[];
}

interface Workflow {
  permissions?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean | string };
  jobs: Record<string, WorkflowJob | undefined>;
}

const workflowPaths = ['.github/workflows/build.yml', '.github/workflows/release.yml'] as const;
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
    const matrixExpression = browserJob.strategy?.matrix?.include;
    expect(typeof matrixExpression).toBe('string');
    const matrixDefinitions = [...(matrixExpression as string).matchAll(/'(\[[\s\S]*?\])'/g)]
      .map((match) => JSON.parse(match[1]!) as BrowserGroup[]);
    expect(matrixDefinitions).toHaveLength(2);
    expect(matrixDefinitions[0]).toEqual([{ group: 'reused' }]);
    const groups = matrixDefinitions[1]!;
    expect(groups).toHaveLength(3);
    const groupedProjects = groups.flatMap((group) => {
      const projectFlags = group.projectFlags ?? '';
      const flags = projectFlags.match(/--project=[\w-]+/g) ?? [];
      expect(projectFlags.replace(/--project=[\w-]+/g, '').trim(), `${group.group} has only project flags`).toBe('');
      return flags.map((flag) => flag.slice('--project='.length));
    });

    expect(groups.map(({ group }) => group)).toEqual([
      'chromium-desktop',
      'chromium-mobile-accessibility',
      'firefox-webkit'
    ]);
    expect(groups.map(({ group, projectFlags }) => [group, projectFlags?.match(/--project=[\w-]+/g)?.map((flag) => flag.slice('--project='.length))])).toEqual([
      ['chromium-desktop', ['chromium-light-desktop', 'chromium-dark-desktop']],
      ['chromium-mobile-accessibility', ['chromium-light-mobile', 'chromium-dark-mobile', 'chromium-forced-colors']],
      ['firefox-webkit', ['firefox-light-desktop', 'webkit-light-desktop']]
    ]);
    expect(configuredProjects).toHaveLength(7);
    expect(new Set(configuredProjects).size).toBe(7);
    expect([...groupedProjects].sort()).toEqual([...configuredProjects].sort());
    expect(new Set(groupedProjects).size).toBe(7);
    expect(browserJob.needs).toEqual(['quality', 'java-handoff', 'browser-plan']);
    expect(browserJob.if).toBeUndefined();
    expect(browserJob['continue-on-error']).toBeUndefined();
    expect(browserJob.strategy?.['fail-fast']).toBe(false);
    expect(browserJob['timeout-minutes']).toBe(95);

    const reused = matrixExpression as string;
    expect(reused).toContain("&& '[{\"group\":\"reused\"}]'");
    expect(reused).toContain('chromium-desktop');
    expect(reused).toContain('chromium-mobile-accessibility');
    expect(reused).toContain('firefox-webkit');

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
    expect(releaseGate.if).toBe("matrix.group != 'reused'");
    expect(releaseGate['continue-on-error']).toBeUndefined();
    expect(releaseGate.run).not.toContain('--skip-graph');
    expect(inventoryBefore.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(inventoryBefore.if).toBe("matrix.group != 'reused'");
    expect(inventoryBefore['continue-on-error']).toBeUndefined();
    expect(inventoryAfter.run).toContain('npm run verify:dist -- --check --json --icon-profile free');
    expect(inventoryAfter['continue-on-error']).toBeUndefined();
    expect(inventoryAfter.if).toBe("${{ matrix.group != 'reused' && always() && steps.tested-dist.outcome == 'success' }}");

    expect(runner.run).toContain('npm run test:browser:dist --');
    expect(runner.run).toContain('tee "build/playwright/${{ matrix.group }}/browser-run.log"');
    expect(runner.run).toContain('--workers=1');
    expect(runner.run).toContain('--retries=2');
    expect(runner.run).toContain('--global-timeout=2100000');
    expect(runner.run).toContain('--output=build/playwright/${{ matrix.group }}/test-results');
    expect(runner.run).toContain('${{ matrix.projectFlags }}');
    expect(runner.run).toContain('set -o pipefail');
    expect(runner.if).toBe("matrix.group != 'reused'");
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
    expect(upload.if).toBe("${{ matrix.group != 'reused' && failure() }}");
    expect(upload.with?.name).toBe('playwright-${{ matrix.group }}');
    expect(upload.with?.path).toContain('playwright-report/');
    expect(upload.with?.path).toContain('build/playwright/${{ matrix.group }}/');
    expect(upload.with?.path).toContain('**/.playwright-artifacts*/**');
    expect(upload.with?.['include-hidden-files']).toBe(true);

    for (const step of steps) {
      if (step.name === 'Report reused browser evidence') continue;
      expect(step.if, `${step.name} is skipped for reused results`).toContain("matrix.group != 'reused'");
    }
    expect(steps.filter(({ if: condition }) => condition === "matrix.group == 'reused'").map(({ name }) => name))
      .toEqual(['Report reused browser evidence']);
  });

  it.each(workflowPaths)('%s runs one guarded deployment smoke and protects publication', async (path) => {
    const workflow = await loadWorkflow(path);
    const deployment = requiredJob(workflow, 'browser-deployment');
    const deploymentSteps = deployment.steps ?? [];
    expect(deployment.needs).toEqual(['quality', 'java-handoff', 'browser-plan', 'browser-tests']);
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
      BROWSER_PLAN_RESULT: '${{ needs.browser-plan.result }}',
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
      expect(release.permissions).toStrictEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
    }
  });

  it('keeps the release and normal-CI browser and smoke jobs in parity', async () => {
    const [build, release] = await Promise.all([
      loadWorkflow('.github/workflows/build.yml'),
      loadWorkflow('.github/workflows/release.yml')
    ]);
    expect(requiredJob(release, 'browser-tests')).toEqual(requiredJob(build, 'browser-tests'));
    const releaseDeployment = requiredJob(release, 'browser-deployment');
    const buildDeployment = requiredJob(build, 'browser-deployment');
    expect({ ...buildDeployment, steps: buildDeployment.steps?.filter(({ name }) => !name?.startsWith('Record browser evidence')) })
      .toEqual(releaseDeployment);
    expect(releaseDeployment.steps?.some(({ name }) => name?.startsWith('Record browser evidence'))).toBe(false);
  });

  it('limits browser lookup permissions to browser-plan and validates the selector shell logic', async () => {
    const [build, release] = await Promise.all([
      loadWorkflow(workflowPaths[0]),
      loadWorkflow(workflowPaths[1])
    ]);
    expect(requiredJob(build, 'dependency-review').permissions, 'build/dependency-review permissions')
      .toStrictEqual({ contents: 'read', 'pull-requests': 'read' });
    for (const [workflowName, workflow] of [['build', build], ['release', release]] as const) {
      expect(workflow.permissions, `${workflowName} defaults`).toStrictEqual({ contents: 'read' });
      const browserPlan = requiredJob(workflow, 'browser-plan');
      expect(browserPlan.permissions, `${workflowName}/browser-plan permissions`)
        .toStrictEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
      for (const [name, job] of Object.entries(workflow.jobs)) {
        if (workflowName === 'release' && name === 'release') continue;
        expect(job?.environment, `${workflowName}/${name} has no approval environment`).toBeUndefined();
        if (name === 'browser-plan' || (workflowName === 'build' && name === 'dependency-review')) continue;
        expect(job?.permissions, `${workflowName}/${name} inherits workflow permissions`).toBeUndefined();
      }
    }

    const selector = requiredStep(requiredJob(build, 'browser-plan'), 'Select browser matrix mode');
    expect(requiredStep(requiredJob(release, 'browser-plan'), 'Select browser matrix mode').run).toBe(selector.run);
    const script = selector.run ?? '';
    for (const [eventName, checkout, lookup, decision, sourceUrl, expected] of [
      ['push', 'success', 'success', 'reuse', 'https://github.com/museumsvictoria/nodel-webui-v2/actions/runs/123', 'reuse'],
      ['push', 'success', 'failure', 'reuse', 'https://example.test/run/123', 'full'],
      ['push', 'success', 'success', 'unknown', 'https://example.test/run/123', 'full'],
      ['pull_request', '', '', '', '', 'full']
    ]) {
      const directory = await mkdtemp(join(tmpdir(), 'browser-selector-'));
      const output = join(directory, 'output');
      const summary = join(directory, 'summary');
      try {
        const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: eventName,
            CHECKOUT_OUTCOME: checkout,
            LOOKUP_OUTCOME: lookup,
            LOOKUP_DECISION: decision,
            SOURCE_URL: sourceUrl,
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: summary
          }
        });
        expect(result.status, result.stderr).toBe(0);
        expect(await readFile(output, 'utf8')).toContain(`decision=${expected}`);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it('keeps smoke gated on every prerequisite and records only successful full-matrix inventory', async () => {
    const build = await loadWorkflow('.github/workflows/build.yml');
    const deployment = requiredJob(build, 'browser-deployment');
    const gate = requiredStep(deployment, 'Require successful prerequisites');
    for (const key of ['QUALITY_RESULT', 'JAVA_HANDOFF_RESULT', 'BROWSER_PLAN_RESULT', 'BROWSER_TESTS_RESULT']) {
      expect(gate.env?.[key]).toContain('needs.');
      expect(gate.run).toContain(`"$${key}" != success`);
    }
    const marker = requiredStep(deployment, 'Record browser evidence (${{ needs.quality.outputs.tree }}, ${{ github.event.pull_request.number || \'main\' }})');
    expect(deployment.steps?.indexOf(marker)).toBe(deployment.steps!.length - 1);
    expect(marker.if).toBe("${{ success() && needs.browser-plan.outputs.decision == 'full' }}");
    expect(marker.uses).toContain('actions/upload-artifact@');
    expect(marker.with).toEqual({
      name: 'browser-tested-${{ needs.quality.outputs.inventory_sha256 }}',
      path: 'build/dist-inventory.json',
      'if-no-files-found': 'error',
      overwrite: true
    });
    expect(marker.with?.path).not.toContain('playwright');

    expect(build.concurrency?.['cancel-in-progress']).toBe('${{ github.event_name == \'pull_request\' }}');
    expect(build.concurrency?.group).toContain("github.event_name == 'pull_request'");
    expect(build.concurrency?.group).toContain('github.run_id');
    const release = await loadWorkflow('.github/workflows/release.yml');
    expect(release.concurrency).toEqual({ group: 'release-${{ github.ref }}', 'cancel-in-progress': false });
  });
});

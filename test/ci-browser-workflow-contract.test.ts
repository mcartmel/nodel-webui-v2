// @vitest-environment node

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

interface WorkflowStep {
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  'timeout-minutes'?: number;
  with?: Record<string, string>;
}

interface BrowserGroup {
  group: string;
  projectFlags: string;
}

interface WorkflowJob {
  if?: string;
  needs?: string[];
  'timeout-minutes'?: number;
  strategy?: {
    'fail-fast'?: boolean;
    matrix?: { include?: BrowserGroup[] };
  };
  steps?: WorkflowStep[];
}

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (source: string) => unknown };

describe('CI browser matrix workflow contract', () => {
  it('partitions every configured Playwright project into three exact CLI groups', async () => {
    const workflowText = await readFile('.github/workflows/build.yml', 'utf8');
    const workflow = yaml.load(workflowText) as { jobs: Record<string, WorkflowJob | undefined> };
    const config = await readFile('playwright.config.ts', 'utf8');
    const configuredProjects = [...config.matchAll(/name:\s*'([^']+)'/g)].map((match) => match[1]!);
    const browserJob = workflow.jobs['browser-tests'];
    if (!browserJob) throw new Error('browser-tests job is missing');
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
    expect([...groupedProjects].sort()).toEqual([...configuredProjects].sort());
    expect(new Set(groupedProjects).size).toBe(groupedProjects.length);
    expect(browserJob.needs).toEqual(['quality', 'java-handoff']);
    expect(browserJob.strategy?.['fail-fast']).toBe(false);
    expect(browserJob.steps?.some(({ name }) => name === 'Download exact tested dist and inventory')).toBe(true);
    expect(browserJob.steps?.some(({ run }) => run?.includes('npm run verify:dist -- --check --json --icon-profile free'))).toBe(true);
    expect(browserJob.steps?.some(({ run }) => /npm run build(?::preview)?\b|vite build/.test(run ?? ''))).toBe(false);

    const runner = browserJob.steps?.find(({ name }) => name === 'Run assigned browser projects against exact dist');
    expect(runner?.run).toContain('npm run test:browser:dist --');
    expect(runner?.run).toContain('tee "build/playwright/${{ matrix.group }}/browser-run.log"');
    expect(runner?.run).toContain('--workers=1');
    expect(runner?.run).toContain('--retries=2');
    expect(runner?.run).toContain('--global-timeout=2100000');
    expect(runner?.run).toContain('--output=build/playwright/${{ matrix.group }}/test-results');
    expect(runner?.run).toContain('${{ matrix.projectFlags }}');
    const runnerIndex = browserJob.steps?.indexOf(runner!) ?? -1;
    const setupMinutes = browserJob.steps?.slice(0, runnerIndex).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0) ?? 0;
    const afterRunnerMinutes = browserJob.steps?.slice(runnerIndex + 1).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0) ?? 0;
    expect(setupMinutes).toBeLessThanOrEqual(31);
    expect(runner?.['timeout-minutes']).toBe(45);
    expect(afterRunnerMinutes).toBeLessThanOrEqual(13);
    expect(browserJob['timeout-minutes']).toBe(95);
    expect(setupMinutes + 45 + afterRunnerMinutes).toBeLessThan(browserJob['timeout-minutes'] ?? 0);
    expect(2_100_000).toBeLessThan(45 * 60_000);
  });

  it('uploads per-group failure diagnostics and gates the single smoke/continuity job', async () => {
    const source = await readFile('.github/workflows/build.yml', 'utf8');
    const workflow = yaml.load(source) as { jobs: Record<string, WorkflowJob | undefined> };
    const browserJob = workflow.jobs['browser-tests'];
    const deployment = workflow.jobs['browser-deployment'];
    if (!browserJob || !deployment) throw new Error('browser matrix or downstream deployment job is missing');
    const browserSteps = browserJob.steps ?? [];
    const upload = browserSteps.find(({ name }) => name === 'Upload group-specific Playwright reports and traces');
    const inventory = browserSteps.find(({ name }) => name === 'Verify tested dist inventory after browser run');
    expect(upload?.if).toBe('${{ failure() }}');
    expect(upload?.with?.name).toBe('playwright-${{ matrix.group }}');
    expect(upload?.with?.path).toContain('playwright-report/');
    expect(upload?.with?.path).toContain('build/playwright/${{ matrix.group }}/');
    expect(upload?.with?.path).toContain('**/.playwright-artifacts*/**');
    expect(upload?.with?.['include-hidden-files']).toBe(true);
    expect(inventory?.if).toContain('always()');
    expect(inventory?.if).toContain("steps.tested-dist.outcome == 'success'");

    expect(deployment.needs).toEqual(['quality', 'java-handoff', 'browser-tests']);
    expect(deployment.if).toBe('${{ always() }}');
    const prerequisiteGate = deployment.steps?.[0];
    expect(prerequisiteGate?.name).toBe('Require successful prerequisites');
    expect(prerequisiteGate?.run).toContain('"$QUALITY_RESULT" != success');
    expect(prerequisiteGate?.run).toContain('"$JAVA_HANDOFF_RESULT" != success');
    expect(prerequisiteGate?.run).toContain('"$BROWSER_TESTS_RESULT" != success');
    expect(prerequisiteGate?.run).toContain('exit 1');
    expect(deployment.steps?.some(({ name }) => name === 'Download exact tested dist and inventory')).toBe(true);
    const bundleGraph = deployment.steps?.find(({ name }) => name === 'Download tested bundle graph for deployment smoke');
    expect(bundleGraph?.uses).toBe('actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333');
    expect(bundleGraph?.with?.name).toBe('review-impact');
    expect(bundleGraph?.with?.path).toBe('build');
    expect(bundleGraph?.run).toBeUndefined();
    const releaseGate = deployment.steps?.find(({ run }) => run?.includes('node scripts/verify-release-gate.mjs --icon-profile free'));
    const deploymentSteps = deployment.steps;
    if (!deploymentSteps || !bundleGraph || !releaseGate) {
      throw new Error('Deployment bundle graph download or release gate step is missing');
    }
    expect(deploymentSteps.indexOf(bundleGraph)).toBeLessThan(deploymentSteps.indexOf(releaseGate));
    const smoke = deployment.steps?.find(({ name }) => name === 'Smoke deployed layouts');
    expect(smoke?.run).toContain('npm run test:deployment:smoke');
    expect(smoke?.if).toBeUndefined();
    expect(smoke?.['timeout-minutes']).toBe(20);
    const smokeUpload = deployment.steps?.find(({ name }) => name === 'Upload deployment smoke failure evidence');
    expect(smokeUpload?.if).toContain("steps.deployment-smoke.outcome == 'failure'");
    expect(smokeUpload?.with?.path).toContain('playwright-report/deployment-smoke/');
    expect(smokeUpload?.with?.path).toContain('test-results/deployment-smoke/');
    expect(smokeUpload?.with?.path).toContain('**/.playwright-artifacts*/**');
    expect(smokeUpload?.with?.['include-hidden-files']).toBe(true);
    expect(deployment['timeout-minutes']).toBe(65);
    const smokeIndex = deployment.steps?.indexOf(smoke!) ?? -1;
    const smokeUploadIndex = deployment.steps?.indexOf(smokeUpload!) ?? -1;
    const beforeSmoke = deployment.steps?.slice(0, smokeIndex).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0) ?? 0;
    const afterSmoke = deployment.steps?.slice(smokeUploadIndex).reduce((total, step) => total + (step['timeout-minutes'] ?? 0), 0) ?? 0;
    expect(beforeSmoke + 20 + afterSmoke).toBeLessThan(deployment['timeout-minutes'] ?? 0);
    expect(deployment.steps?.some(({ run }) => run?.includes('npm run verify:dist -- --check --json --icon-profile free'))).toBe(true);
    expect(source).toContain('name: tested-dist');
  });
});

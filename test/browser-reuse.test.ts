import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyBrowserReuseSwitch,
  decideBrowserReuse,
  evaluateBrowserReuse
} from '../scripts/browser-reuse.mjs';

const now = Date.parse('2026-12-31T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const sha = (n: string) => n.repeat(40).slice(0, 40);
const digest = 'a'.repeat(64);
const tree = sha('b');
const head = sha('c');
const mainSha = sha('d');
const input = {
  repository: 'example/nodel', eventName: 'push', ref: 'refs/heads/main', sha: mainSha,
  runId: 99, runAttempt: 1, inventorySha256: digest, tree
};
const pull = {
  id: 93, number: 93, merged_at: iso(now - 60_000), merge_commit_sha: mainSha,
  base: { ref: 'main', sha: sha('e'), repo: { full_name: input.repository } },
  head: { sha: head, repo: { full_name: input.repository } }
};
const run = (overrides: Record<string, any> = {}) => ({
  id: 1, run_attempt: 1, run_number: 10, event: 'push', head_sha: mainSha,
  head_branch: 'main', path: '.github/workflows/build.yml', status: 'completed',
  conclusion: 'success', created_at: iso(now - 60_000), repository: { full_name: input.repository },
  head_repository: { full_name: input.repository }, ...overrides
});
const successfulStep = (name: string, completed: number, number: number) => ({
  name, number, status: 'completed', conclusion: 'success', completed_at: iso(completed), started_at: iso(completed - 1000)
});
type ProofFixture = {
  jobs: Array<{ name: string; [key: string]: any; steps?: Array<Record<string, any>> }>;
  commit: { sha: string; tree: { sha: string } };
  artifacts: Array<Record<string, any>>;
  compare?: { behind_by: number };
};
function proof(candidate = run(), overrides: Record<string, any> = {}): ProofFixture {
  const start = Date.parse(candidate.created_at as string);
  const browserEnds = [start + 5_000, start + 6_000, start + 7_000];
  const deployStart = start + 8_000;
  const smoke = deployStart + 2_000;
  const final = smoke + 1_000;
  const deployEnd = final + 2_000;
  const jobs = [
    ...['chromium-desktop', 'chromium-mobile-accessibility', 'firefox-webkit'].map((group, i) => ({
      id: i + 1,
      name: `Browser tests (${group})`, run_id: candidate.id, run_attempt: candidate.run_attempt,
      status: 'completed', conclusion: 'success', started_at: iso(start), completed_at: iso(browserEnds[i]!),
      steps: [successfulStep('Run assigned browser projects against exact dist', browserEnds[i]!, 1)]
    })),
    { id: 4, name: 'browser-deployment', run_id: candidate.id, run_attempt: candidate.run_attempt,
      status: 'completed', conclusion: 'success', started_at: iso(deployStart), completed_at: iso(deployEnd), steps: [
        successfulStep('Smoke deployed layouts', smoke, 1),
        successfulStep('Verify exact dist continuity after smoke', final, 2),
        { ...successfulStep(`Record browser evidence (${tree}, ${candidate.event === 'pull_request' ? 93 : 'main'})`, final + 1_000, 3), started_at: iso(final) },
        { name: 'Complete job', number: 4 }
      ] }
  ];
  return {
    jobs, commit: { sha: candidate.head_sha, tree: { sha: tree } },
    artifacts: [{ id: 20, name: `browser-tested-${digest}`, expired: false, created_at: iso(final + 1_000), expires_at: iso(now + 86_400_000) }],
    ...overrides
  };
}
const evaluate = (pulls: Parameters<typeof decideBrowserReuse>[1]['pulls'] = [], runs: Parameters<typeof decideBrowserReuse>[1]['runs'] = [run()], proofs: Parameters<typeof decideBrowserReuse>[1]['proofs'] = new Map([[1, proof()]])) =>
  decideBrowserReuse(input, { pulls, runs, proofs }, now);
const result = (pulls: Parameters<typeof decideBrowserReuse>[1]['pulls'] = [], runs: Parameters<typeof decideBrowserReuse>[1]['runs'] = [run()], proofs: Parameters<typeof decideBrowserReuse>[1]['proofs'] = new Map([[1, proof()]])) => evaluate(pulls, runs, proofs).decision;

describe('browser reuse CLI', () => {
  it.each([
    [undefined, 'invalid-context'], ['', 'invalid-context'], ['0', 'invalid-context'], ['01', 'invalid-context'],
    ['1.0', 'invalid-context'], ['1e0', 'invalid-context'], ['9007199254740992', 'invalid-context'],
    ['2', 'current-run-rerun'], ['1', 'invalid-checkout'] // Only attempt 1 reaches the synthetic SHA check.
  ])('checks GITHUB_RUN_ATTEMPT=%s before checkout', (attempt, reason) => {
    const output = execFileSync(process.execPath, ['scripts/browser-reuse.mjs'], {
      encoding: 'utf8',
      env: {
        GITHUB_REPOSITORY: input.repository, GITHUB_EVENT_NAME: input.eventName, GITHUB_REF: input.ref,
        GITHUB_SHA: input.sha, GITHUB_RUN_ID: String(input.runId), GITHUB_RUN_ATTEMPT: attempt,
        INVENTORY_SHA256: digest, CI_BROWSER_REUSE: 'on'
      }
    });
    expect(output).toBe(`decision=full\nreason=${reason}\nsource_url=\n`);
  });
});

describe('browser reuse pure decision', () => {
  it('accepts exact successful main evidence and applies only the exact lowercase switch', () => {
    const eligible = evaluate();
    expect(eligible).toMatchObject({ decision: 'reuse', reason: 'matching-browser-evidence' });
    expect(eligible.sourceUrl).toBe('https://github.com/example/nodel/actions/runs/1');
    expect(applyBrowserReuseSwitch(eligible, 'on').decision).toBe('reuse');
    for (const value of ['', 'ON', 'true', 'On', undefined]) {
      expect(applyBrowserReuseSwitch(eligible, value).decision).toBe('full');
    }
    expect(applyBrowserReuseSwitch(eligible, 'ON').reason).toBe('reuse-disabled');
  });

  it('vetoes latest completed failure/cancellation for either candidate before accepting green evidence', () => {
    const main = run();
    const prRun = run({ id: 2, event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const mainNewerFail = run({ id: 3, run_number: 11, conclusion: 'failure', created_at: iso(now - 30_000) });
    expect(result([pull], [main, prRun, mainNewerFail], new Map([[1, proof(main)], [2, proof(prRun)]]))).toBe('full');
    const prCancelled = { ...prRun, conclusion: 'cancelled' };
    expect(evaluate([pull], [main, prCancelled], new Map([[1, proof(main)]])).reason).toBe('candidate-run-cancelled');
    expect(evaluate([], [main, { ...main, id: 3, run_number: 11, status: 'in_progress', run_attempt: 2 }]).reason)
      .toBe('candidate-rerun-in-progress');
  });

  it('never skips the current run ID when checking for a hidden failed attempt', () => {
    const current = run({ id: input.runId, status: 'in_progress', conclusion: null });
    const pr = run({ event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const proofs = new Map([[pr.id, proof(pr, { compare: { behind_by: 0 } })]]);
    expect(result([pull], [current, pr], proofs)).toBe('reuse');
    expect(evaluate([pull], [{ ...current, run_attempt: 2 }, pr], proofs).reason).toBe('candidate-rerun-in-progress');
    expect(decideBrowserReuse({ ...input, runAttempt: 2 }, { pulls: [pull], runs: [pr], proofs }, now).reason)
      .toBe('current-run-rerun');
  });

  it('requires the exact checked-out marker identity and rejects wrong PR sharing the same head', () => {
    const candidate = run({ event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const prProof = proof(candidate);
    prProof.jobs.at(-1)!.steps![2] = { ...prProof.jobs.at(-1)!.steps![2], name: `Record browser evidence (${tree}, 92)` };
    expect(evaluate([pull], [candidate], new Map([[1, prProof]])).reason).toBe('invalid-browser-evidence-step');
    const otherPr = { ...pull, number: 92 };
    expect(result([otherPr], [candidate], new Map([[1, proof(candidate)]]))).toBe('full');
    const syntheticCheckout = { ...proof(candidate), compare: { behind_by: 0 } };
    syntheticCheckout.jobs.at(-1)!.steps![2] = { ...syntheticCheckout.jobs.at(-1)!.steps![2], name: `Record browser evidence (${tree}, 93)` };
    expect(result([pull], [candidate], new Map([[1, syntheticCheckout]]))).toBe('reuse');
  });

  it('uses commits/<sha>/pulls rather than run.pull_requests and requires unambiguous same-repo association', () => {
    expect(result([pull], [run({ pull_requests: [] })])).toBe('reuse');
    expect(result([], [run({ actor: { login: 'automation[bot]' } })])).toBe('reuse');
    expect(result([], [run({ path: '.github/workflows/other.yml' })])).toBe('full');
    const forkRun = run({ head_repository: { full_name: 'fork/nodel' } });
    expect(result([{ ...pull, head: { ...pull.head, repo: { full_name: 'fork/nodel' } } }], [forkRun])).toBe('full');
    expect(evaluate([pull, { ...pull, number: 94 }]).reason).toBe('ambiguous-merged-pr');
  });

  it('requires newest non-reused complete jobs, successful named steps, and matching attempt metadata', () => {
    const reused = proof();
    reused.jobs.push({ name: 'Browser tests (reused)', steps: [] });
    expect(evaluate([], [run()], new Map([[1, reused]])).reason).toBe('reused-run');
    for (const mutate of [
      (p: any) => { p.jobs[0].steps = []; },
      (p: any) => { p.jobs[0].run_attempt = 2; },
      (p: any) => { p.jobs[1].conclusion = 'failure'; },
      (p: any) => { p.jobs[p.jobs.length - 1].steps[1].conclusion = 'failure'; },
      (p: any) => { p.jobs[p.jobs.length - 1].steps[2].name = 'Record browser evidence (wrong)'; }
    ]) {
      const p = proof(); mutate(p);
      expect(result([], [run()], new Map([[1, p]]))).toBe('full');
    }
  });

  it('rejects malformed, stale, future, partial and mismatched evidence', () => {
    expect(evaluate([], [{ ...run(), created_at: 'not-date' }]).decision).toBe('full');
    const staleRun = run({ created_at: iso(now - 90_000_000) });
    const stale = proof(staleRun);
    expect(evaluate([], [staleRun], new Map([[1, stale]])).reason).toBe('stale-browser-evidence');
    expect(evaluate([], [run()], new Map([[1, { ...proof(), commit: { sha: mainSha, tree: { sha: sha('a') } } }]])).reason).toBe('different-tree');
    const wrongDigest = proof(); wrongDigest.artifacts[0]!.name = `browser-tested-${'f'.repeat(64)}`;
    expect(result([], [run()], new Map([[1, wrongDigest]]))).toBe('full');
    const duplicate = proof(); duplicate.artifacts.push({ ...duplicate.artifacts[0] });
    expect(result([], [run()], new Map([[1, duplicate]]))).toBe('full');
    const expired = proof(); expired.artifacts[0]!.expires_at = iso(now - 1);
    expect(result([], [run()], new Map([[1, expired]]))).toBe('full');
    const future = proof(); future.artifacts[0]!.created_at = iso(now + 1);
    expect(result([], [run()], new Map([[1, future]]))).toBe('full');
  });

  it('accepts an unexpired marker only within the upload step, including both endpoints', () => {
    const p = proof();
    const upload = p.jobs.at(-1)!.steps![2]!;
    const end = Date.parse(upload.completed_at as string);
    const start = end - 500; // Leave a gap after the final inventory step.
    upload.started_at = iso(start);
    const marker = p.artifacts[0]!;
    const decide = () => evaluate([], [run()], new Map([[1, p]]));

    for (const created of [start, start + 250, end]) {
      marker.created_at = iso(created);
      expect(decide().decision).toBe('reuse');
    }
    for (const created of [start - 1, end + 1, now - 120_000]) {
      marker.created_at = iso(created);
      expect(decide().reason).toBe('invalid-marker-time');
    }
    marker.created_at = iso(end);
    marker.expires_at = iso(now);
    expect(decide().decision).toBe('full');
  });

  it('requires the upload step to be ordered between inventory completion and job completion', () => {
    const p = proof();
    const job = p.jobs.at(-1)!;
    const inventory = job.steps![1]!;
    const upload = job.steps![2]!;
    const decide = () => evaluate([], [run()], new Map([[1, p]]));

    upload.started_at = iso(Date.parse(inventory.completed_at as string) - 1);
    expect(decide().reason).toBe('invalid-browser-evidence-step');
    upload.started_at = inventory.completed_at;
    upload.completed_at = iso(Date.parse(job.completed_at as string) + 1);
    expect(decide().reason).toBe('invalid-browser-evidence-step');
  });

  it('requires PR ancestry and rejects malformed/ambiguous run metadata', () => {
    const candidate = run({ event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const p = proof(candidate); p.compare = { behind_by: 1 };
    expect(evaluate([pull], [candidate], new Map([[1, p]])).reason).toBe('pr-head-behind-base');
    expect(evaluate([], [run(), run({ id: 1 })]).reason).toBe('invalid-run-metadata');
    expect(evaluate([], [run(), run({ id: 2, run_number: 10 })]).reason).toBe('ambiguous-newest-run');
  });
});

describe('browser reuse GitHub reader', () => {
  afterEach(() => vi.useRealTimers());
  const context = { ...input, eventName: 'push' };

  it('returns full for PR without any API lookup', async () => {
    const fetchImpl = vi.fn();
    const decision = await evaluateBrowserReuse({ ...context, eventName: 'pull_request', ref: 'refs/pull/93/merge' }, { token: 'x', fetchImpl });
    expect(decision.reason).toBe('pull-request');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['refs/heads/main', 'refs/tags/v1.2.3'])('forces reruns of %s to full even without a current run listing', async (ref) => {
    const fetchImpl = vi.fn();
    const decision = await evaluateBrowserReuse({ ...context, ref, runAttempt: 2 }, { token: 'x', fetchImpl });
    expect(decision).toMatchObject({ decision: 'full', reason: 'current-run-rerun' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses a paginated commits PR lookup when run.pull_requests is empty', async () => {
    const observed: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      observed.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/commits/${mainSha}/pulls`)) {
        return parsed.searchParams.get('page') === '1'
          ? response([{ ...pull, id: 92, merge_commit_sha: sha('f') }], '<https://api.github.com/ignored?page=2>; rel="next"')
          : response([pull]);
      }
      if (parsed.pathname.endsWith('/actions/workflows/build.yml/runs')) {
        const rows = parsed.searchParams.get('head_sha') === mainSha ? [run({ pull_requests: [] })] : [];
        return response({ workflow_runs: rows, total_count: rows.length });
      }
      if (parsed.pathname.endsWith('/attempts/1/jobs')) return response({ jobs: proof().jobs, total_count: proof().jobs.length });
      if (parsed.pathname.endsWith(`/git/commits/${mainSha}`)) return response({ sha: mainSha, tree: { sha: tree } });
      if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: proof().artifacts, total_count: 1 });
      throw new Error(parsed.pathname);
    });
    const decision = await evaluateBrowserReuse(context, { token: 'token', fetchImpl: fetchImpl as any, now: () => now });
    expect(decision.decision).toBe('reuse');
    expect(observed.filter((url) => url.includes(`/commits/${mainSha}/pulls`))).toHaveLength(2);
    expect(observed.filter((url) => url.includes('workflows/build.yml/runs'))).toHaveLength(4);
  });

  async function tagWithGreenPr(mainRun: ReturnType<typeof run>) {
    const tag = { ...context, ref: 'refs/tags/v1.2.3' };
    const prRun = run({ id: 2, run_attempt: 1, event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const mainProof = proof();
    const prProof = { ...proof(prRun), compare: { behind_by: 0 } };
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/commits/${mainSha}/pulls`)) return response([pull]);
      if (parsed.pathname.endsWith('/actions/workflows/build.yml/runs')) {
        const rows = parsed.searchParams.get('head_sha') === mainSha ? [mainRun] : [prRun];
        return response({ workflow_runs: rows, total_count: rows.length });
      }
      if (parsed.pathname.endsWith('/attempts/1/jobs')) {
        const proofRow = parsed.pathname.includes('/runs/2/') ? prProof : mainProof;
        return response({ jobs: proofRow.jobs, total_count: proofRow.jobs.length });
      }
      if (parsed.pathname.endsWith(`/git/commits/${mainSha}`)) return response({ sha: mainSha, tree: { sha: sha('a') } });
      if (parsed.pathname.endsWith(`/git/commits/${head}`)) return response({ sha: head, tree: { sha: tree } });
      if (parsed.pathname.endsWith(`/compare/${pull.base.sha}...${pull.head.sha}`)) return response({ behind_by: 0 });
      if (parsed.pathname.endsWith('/artifacts')) {
        const artifacts = parsed.pathname.includes('/runs/2/') ? prProof.artifacts : mainProof.artifacts;
        return response({ artifacts, total_count: artifacts.length });
      }
      throw new Error(parsed.pathname);
    });
    const decision = await evaluateBrowserReuse(tag, { token: 'token', fetchImpl: fetchImpl as any, now: () => now });
    return { decision, seen };
  }

  it('checks PR-head ancestry when a tag falls back from unusable main evidence', async () => {
    const { decision, seen } = await tagWithGreenPr(run());
    expect(decision).toMatchObject({ decision: 'reuse', sourceUrl: `https://github.com/${input.repository}/actions/runs/2` });
    expect(seen).toContain(`https://api.github.com/repos/${input.repository}/compare/${pull.base.sha}...${pull.head.sha}`);
  });

  it('allows a tag to use green PR evidence without waiting for an initial main attempt', async () => {
    const { decision } = await tagWithGreenPr(run({ status: 'in_progress', conclusion: null }));
    expect(decision).toMatchObject({ decision: 'reuse', sourceUrl: `https://github.com/${input.repository}/actions/runs/2` });
    const unrelated = await tagWithGreenPr(run({ head_branch: 'other', conclusion: 'failure' }));
    expect(unrelated.decision.decision).toBe('reuse');
  });

  it.each([
    { path: undefined }, { path: '.github/workflows/other.yml' }, { event: null }, { event: 'bad' },
    { head_sha: undefined }, { head_sha: head }, { head_sha: 'bad' }, { head_branch: undefined }, { head_branch: ' ' },
    { repository: null }, { repository: { full_name: 'other/nodel' } }, { head_repository: null },
    { head_repository: { full_name: 'other/nodel' } }, { run_attempt: 0 }, { run_number: null }, { id: 2 },
    { created_at: 'bad' }, { status: 'in_progress' }, { status: null }, { conclusion: undefined }
  ])('does not fall back to a green PR when the failed main listing is malformed: %o', async (fields) => {
    const { decision, seen } = await tagWithGreenPr(run({ conclusion: 'failure', ...fields }));
    expect(decision.decision).toBe('full');
    expect(seen).toHaveLength(3); // Stop before reading either proof.
  });

  it('reuses a matching main run for a release tag while discovering its PR candidate', async () => {
    const tag = { ...context, ref: 'refs/tags/v1.2.3' };
    const mainRun = run();
    const prRun = run({ id: 2, event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/commits/${mainSha}/pulls`)) return response([pull]);
      if (parsed.pathname.endsWith('/actions/workflows/build.yml/runs')) {
        const rows = parsed.searchParams.get('head_sha') === mainSha ? [mainRun] : [prRun];
        return response({ workflow_runs: rows, total_count: rows.length });
      }
      const candidate = parsed.pathname.includes('/runs/2/') ? prRun : mainRun;
      const candidateProof = proof(candidate);
      if (parsed.pathname.endsWith('/attempts/1/jobs')) return response({ jobs: candidateProof.jobs, total_count: candidateProof.jobs.length });
      if (parsed.pathname.endsWith(`/git/commits/${candidate.head_sha}`)) return response({ sha: candidate.head_sha, tree: { sha: tree } });
      if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: candidateProof.artifacts, total_count: 1 });
      throw new Error(parsed.pathname);
    });
    const decision = await evaluateBrowserReuse(tag, { token: 'token', fetchImpl: fetchImpl as any, now: () => now });
    expect(decision).toMatchObject({ decision: 'reuse', sourceUrl: `https://github.com/${input.repository}/actions/runs/1` });
    expect(seen.some((url) => url.includes(`head_sha=${head}`))).toBe(true);
    expect(seen.some((url) => url.includes('/compare/'))).toBe(false); // main evidence short-circuits before PR proof.
  });

  it('does not fall back to matching PR evidence after a failed main candidate', async () => {
    const tag = { ...context, ref: 'refs/tags/v1.2.3' };
    const failedMain = run({ conclusion: 'failure' });
    const prRun = run({ id: 2, event: 'pull_request', head_sha: head, head_branch: 'topic' });
    const rows = [failedMain, prRun];
    const fetchImpl = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/commits/${mainSha}/pulls`)) return response([pull]);
      if (parsed.pathname.endsWith('/actions/workflows/build.yml/runs')) {
        const selected = rows.filter((item) => item.head_sha === parsed.searchParams.get('head_sha'));
        return response({ workflow_runs: selected, total_count: selected.length });
      }
      throw new Error(parsed.pathname);
    });
    const decision = await evaluateBrowserReuse(tag, { token: 'token', fetchImpl: fetchImpl as any, now: () => now });
    expect(decision.reason).toBe('candidate-run-failed');
    expect(fetchImpl).toHaveBeenCalledTimes(3); // PR lookup and both candidate histories; no proof is read after veto.
  });

  it('rejects a group completed in the future', () => {
    const p = proof();
    p.jobs[0]!.completed_at = iso(now + 1);
    expect(evaluate([], [run()], new Map([[1, p]])).reason).toBe('invalid-job-time');
  });

  it('fails closed on request timeout and incomplete pagination', async () => {
    vi.useFakeTimers();
    const hanging = evaluateBrowserReuse(context, { token: 'x', fetchImpl: (() => new Promise(() => {})) as any, requestTimeoutMs: 5, overallTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(6);
    expect((await hanging).reason).toBe('github-metadata-unavailable');
    const incomplete = vi.fn(async (url: string) => new URL(url).pathname.endsWith(`/commits/${mainSha}/pulls`)
      ? response([]) : response({ workflow_runs: [], total_count: 2 }));
    const failed = await evaluateBrowserReuse(context, { token: 'x', fetchImpl: incomplete as any, now: () => now });
    expect(failed.decision).toBe('full');
    expect(failed.reason).toBe('github-metadata-unavailable');
  });

  it('aborts the request that crosses the shared deadline even when each response fits its own timeout', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const startedAt = performance.now();
    const elapsed = () => performance.now() - startedAt;
    const base = `/repos/${input.repository}`;
    const pullsPath = `${base}/commits/${mainSha}/pulls`;
    const runsPath = `${base}/actions/workflows/build.yml/runs`;
    const jobsPath = `${base}/actions/runs/1/attempts/1/jobs`;
    const { jobs } = proof();
    const bodies = new Map<string, unknown>([
      [pullsPath, []],
      [runsPath, { workflow_runs: [run()], total_count: 1 }],
      [jobsPath, { jobs, total_count: jobs.length }]
    ]);
    const started: Array<[string, number]> = [];
    const completed: string[] = [];
    const aborted: Array<[string, number]> = [];
    const fetchImpl = (url: string, { signal }: RequestInit) => {
      const path = new URL(url).pathname;
      started.push([path, elapsed()]);
      if (!bodies.has(path)) throw new Error(`Unexpected request: ${path}`);
      return new Promise<Response>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          aborted.push([path, elapsed()]);
          reject(signal?.reason);
        };
        const timer = setTimeout(() => {
          // The reader also aborts successful requests in cleanup; count only interrupted responses.
          signal?.removeEventListener('abort', abort);
          completed.push(path);
          resolve(Response.json(bodies.get(path)));
        }, 4);
        signal?.addEventListener('abort', abort, { once: true });
      });
    };

    // Responses would complete at 4, 8, and 12 ms; the third gets only the remaining 2 ms.
    const deadline = evaluateBrowserReuse(context, {
      token: 'x', fetchImpl, now: () => now, requestTimeoutMs: 8, overallTimeoutMs: 10
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(started).toEqual([[pullsPath, 0], [runsPath, 4], [jobsPath, 8]]);
    expect(completed).toEqual([pullsPath, runsPath]);
    expect(aborted).toEqual([[jobsPath, 10]]);
    expect(await deadline).toMatchObject({ decision: 'full', reason: 'github-metadata-unavailable' });
  });

  it('rejects an active rerun discovered during the final refresh', async () => {
    let runReads = 0;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/commits/${mainSha}/pulls`)) return response([]);
      if (parsed.pathname.endsWith('/actions/workflows/build.yml/runs')) {
        runReads += 1;
        const candidate = run();
        const latest = runReads > 1 ? { ...candidate, status: 'in_progress', run_attempt: 2 } : candidate;
        return response({ workflow_runs: [latest], total_count: 1 });
      }
      if (parsed.pathname.endsWith('/attempts/1/jobs')) return response({ jobs: proof().jobs, total_count: proof().jobs.length });
      if (parsed.pathname.endsWith(`/git/commits/${mainSha}`)) return response({ sha: mainSha, tree: { sha: tree } });
      if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: proof().artifacts, total_count: 1 });
      throw new Error(parsed.pathname);
    });
    const changing = await evaluateBrowserReuse(context, { token: 'x', fetchImpl: fetchImpl as any, now: () => now });
    expect(changing.reason).toBe('candidate-rerun-in-progress');
    expect(runReads).toBe(2);
    expect(calls).toHaveLength(6); // PR lookup, initial history, three proof reads, refreshed history.
  });
});

function response(body: unknown, link: string | null = null) {
  return { ok: true, json: async () => body, headers: { get: () => link } };
}

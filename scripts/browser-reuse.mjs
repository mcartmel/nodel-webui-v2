import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workflow = '.github/workflows/build.yml';
const browserJobs = ['chromium-desktop', 'chromium-mobile-accessibility', 'firefox-webkit']
  .map((group) => `Browser tests (${group})`);
const playwrightStep = 'Run assigned browser projects against exact dist';
const smokeStep = 'Smoke deployed layouts';
const inventoryStep = 'Verify exact dist continuity after smoke';
const evidenceStepPrefix = 'Record browser evidence (';
const day = 24 * 60 * 60_000;
const shaPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const markerPattern = /^browser-tested-[a-f0-9]{64}$/;
const repoPattern = /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i;
const timestampPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const activeStatuses = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);

const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const validId = (value) => Number.isSafeInteger(value) && value > 0;
const parseId = (value) => matches(/^[1-9]\d*$/, value) ? Number(value) : NaN;
const sameRepo = (repo, input) => typeof repo?.full_name === 'string'
  && repo.full_name.toLowerCase() === input.repository.toLowerCase();
const full = (reason) => ({ decision: 'full', reason, sourceUrl: '' });

function time(value) {
  if (!matches(timestampPattern, value)) return NaN;
  const parsed = Date.parse(value);
  const iso = value.length === 20 ? value.replace('Z', '.000Z') : value;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === iso ? parsed : NaN;
}

function contextProblem(input) {
  if (input.eventName === 'pull_request' || input.eventName === 'pull_request_target') return 'pull-request';
  if (input.eventName !== 'push' || !(input.ref === 'refs/heads/main'
    || (typeof input.ref === 'string' && input.ref.startsWith('refs/tags/') && input.ref.length > 'refs/tags/'.length))) {
    return 'ineligible-event';
  }
  if (!matches(repoPattern, input.repository) || !matches(shaPattern, input.sha)
    || !validId(input.runId) || !validId(input.runAttempt) || !matches(digestPattern, input.inventorySha256)) return 'invalid-context';
  // A rerun keeps its ID and can replace the failed attempt in GitHub's listing.
  if (input.runAttempt !== 1) return 'current-run-rerun';
  if (!matches(shaPattern, input.tree)) return 'invalid-checkout';
  return null;
}

function selectPull(input, pulls, now) {
  // Do not use run.pull_requests: the API can omit that association even for same-repo PRs.
  const merged = pulls.filter((pr) => pr?.merge_commit_sha === input.sha && pr.merged_at != null
    && pr.base?.ref === 'main' && sameRepo(pr.base.repo, input));
  if (merged.length > 1) return { problem: 'ambiguous-merged-pr' };
  const pull = merged[0];
  if (!pull || !sameRepo(pull.head?.repo, input)) return {};
  if (!validId(pull.number) || !(time(pull.merged_at) <= now) || !matches(shaPattern, pull.head.sha) || !matches(shaPattern, pull.base.sha)) {
    return { problem: 'invalid-merged-pr' };
  }
  return { pull };
}

// build.yml only handles pushes and pull requests. A fork can be a real PR
// head, but never the head repository of a push in this repository.
function validRunIdentity(input, pull, run) {
  if (run.path !== workflow || !sameRepo(run.repository, input)
    || !matches(shaPattern, run.head_sha) || (run.head_sha !== input.sha && run.head_sha !== pull?.head.sha)
    || !matches(/^\S+$/, run.head_branch)) return false;
  if (run.event === 'push') return sameRepo(run.head_repository, input);
  return run.event === 'pull_request' && matches(repoPattern, run.head_repository?.full_name);
}

function selectRuns(input, pull, runs, now) {
  const ids = new Set();
  const main = [];
  const pr = [];
  for (const run of runs) {
    // Validate the scoped listing before filtering. Missing identity is not
    // evidence that a possibly failed run belongs to a different history.
    const created = time(run?.created_at);
    if (!validId(run?.id) || ids.has(run.id) || !validId(run.run_attempt) || !validId(run.run_number)
      || !(created <= now) || !validRunIdentity(input, pull, run)) {
      return { problem: 'invalid-run-metadata' };
    }
    ids.add(run.id);
    const mainPush = run.event === 'push' && run.head_sha === input.sha && run.head_branch === 'main';
    const prHead = run.event === 'pull_request' && run.head_sha === pull?.head.sha && sameRepo(run.head_repository, input);
    const active = activeStatuses.has(run.status);
    if (run.id === input.runId && (!mainPush || input.ref !== 'refs/heads/main' || !active)) {
      return { problem: 'invalid-run-metadata' };
    }
    if (!mainPush && !prHead) continue;
    if (active) {
      if (run.run_attempt > 1) return { problem: 'candidate-rerun-in-progress' };
      if (run.conclusion !== null) return { problem: 'invalid-run-metadata' };
      continue;
    }
    if (run.status !== 'completed' || !matches(/^[a-z_]+$/, run.conclusion)) return { problem: 'invalid-run-metadata' };
    (mainPush ? main : pr).push({ run, created });
  }

  const selected = [];
  for (const completed of [main, pr]) {
    // A rerun changes attempt/status, not the original run's place in history.
    completed.sort((a, b) => b.created - a.created || b.run.run_number - a.run.run_number);
    const [latest, next] = completed;
    if (!latest) continue;
    if (next && latest.created === next.created && latest.run.run_number === next.run.run_number) {
      return { problem: 'ambiguous-newest-run' };
    }
    selected.push(latest.run);
  }
  // Evaluate the veto across both histories before checking either source's positive evidence.
  const veto = selected.find((run) => run.conclusion !== 'success');
  if (veto) return { problem: veto.conclusion === 'cancelled' ? 'candidate-run-cancelled'
    : veto.conclusion === 'failure' ? 'candidate-run-failed' : 'candidate-run-not-successful' };
  return { selected };
}

function uniqueStep(job, name) {
  const steps = job.steps.filter((step) => step?.name === name);
  return steps.length === 1 ? steps[0] : undefined;
}

function successfulEnd(step, start, end) {
  const completed = time(step?.completed_at);
  return step?.status === 'completed' && step.conclusion === 'success' && completed >= start && completed <= end
    ? completed : NaN;
}

function checkJobs(input, pull, run, jobs, now) {
  if (!Array.isArray(jobs)) return { problem: 'incomplete-browser-attempt' };
  const matrix = jobs.filter((job) => typeof job?.name === 'string' && job.name.startsWith('Browser tests ('));
  if (matrix.some((job) => job.name === 'Browser tests (reused)')) return { problem: 'reused-run' };
  if (matrix.length !== browserJobs.length) return { problem: 'incomplete-browser-attempt' };
  let firstBrowserEnd = Infinity;
  let lastBrowserEnd = 0;
  for (const name of [...browserJobs, 'browser-deployment']) {
    const matching = jobs.filter((job) => job?.name === name);
    const job = matching[0];
    if (matching.length !== 1 || job.run_id !== run.id || job.run_attempt !== run.run_attempt
      || job.status !== 'completed' || job.conclusion !== 'success' || !Array.isArray(job.steps)) {
      return { problem: 'incomplete-browser-attempt' };
    }
    const start = time(job.started_at);
    const end = time(job.completed_at);
    if (!(start >= time(run.created_at) && start <= end && end <= now)) return { problem: 'invalid-job-time' };
    if (name !== 'browser-deployment') {
      if (!Number.isFinite(successfulEnd(uniqueStep(job, playwrightStep), start, end))) return { problem: 'incomplete-browser-attempt' };
      firstBrowserEnd = Math.min(firstBrowserEnd, end);
      lastBrowserEnd = Math.max(lastBrowserEnd, end);
    } else {
      if (now - firstBrowserEnd > day) return { problem: 'stale-browser-evidence' };
      const smoke = successfulEnd(uniqueStep(job, smokeStep), start, end);
      const inventory = uniqueStep(job, inventoryStep);
      const final = successfulEnd(inventory, smoke, end);
      if (!(start >= lastBrowserEnd && final >= smoke)) return { problem: 'incomplete-deployment-attempt' };
      // The run head SHA can be shared by different PR merge checkouts. Bind
      // the marker to this attempt's actual checkout and the merged PR number.
      const origin = run.event === 'pull_request' ? pull.number : 'main';
      const uploads = job.steps.filter((step) => typeof step?.name === 'string' && step.name.startsWith(evidenceStepPrefix));
      const upload = uploads[0];
      const uploadStart = time(upload?.started_at);
      const uploadEnd = successfulEnd(upload, uploadStart, end);
      if (uploads.length !== 1 || upload.name !== `${evidenceStepPrefix}${input.tree}, ${origin})`
        || !validId(inventory.number) || !validId(upload.number) || upload.number <= inventory.number
        || !(uploadStart >= final && Number.isFinite(uploadEnd))
        || job.steps.slice(job.steps.indexOf(upload) + 1).some((step) => step?.name !== 'Complete job'
          && !(typeof step?.name === 'string' && step.name.startsWith('Post ')))) {
        return { problem: 'invalid-browser-evidence-step' };
      }
      return { uploadStart, uploadEnd };
    }
  }
  return { problem: 'incomplete-browser-attempt' };
}

function assessCandidate(input, pull, run, proof, now) {
  if (!proof) return full('missing-attempt-evidence');
  const upload = checkJobs(input, pull, run, proof.jobs, now);
  if (upload.problem) return full(upload.problem);
  if (proof.commit?.sha !== run.head_sha || proof.commit.tree?.sha !== input.tree) return full('different-tree');
  if (run.event === 'pull_request' && (!pull || proof.compare?.behind_by !== 0)) return full('pr-head-behind-base');

  const markers = (proof.artifacts ?? []).filter((artifact) => matches(markerPattern, artifact?.name)
    && artifact.expired !== true && !(time(artifact.expires_at) <= now));
  if (markers.length !== 1) return full('missing-or-duplicate-marker');
  const marker = markers[0];
  if (marker.name !== `browser-tested-${input.inventorySha256}`) return full('different-inventory');
  const created = time(marker.created_at);
  // GitHub lists artifacts by run, not attempt. Bind the marker to the verified
  // upload step. GitHub can report creation and step completion in the same second.
  if (marker.expired !== false || !(time(marker.expires_at) > now)
    || !(created >= upload.uploadStart && created <= upload.uploadEnd)) return full('invalid-marker-time');

  return { decision: 'reuse', reason: 'matching-browser-evidence', sourceUrl: `https://github.com/${input.repository}/actions/runs/${run.id}` };
}

/** Pure decision over GitHub response rows. `now` is epoch milliseconds. */
export function decideBrowserReuse(input, { pulls, runs, proofs }, now) {
  const invalid = contextProblem(input);
  if (invalid) return full(invalid);
  if (!Number.isFinite(now)) return full('invalid-clock');
  const { pull, problem: pullProblem } = selectPull(input, pulls, now);
  if (pullProblem) return full(pullProblem);
  const { selected, problem } = selectRuns(input, pull, runs, now);
  if (problem) return full(problem);
  let result = full('no-completed-candidate');
  for (const run of selected) {
    result = assessCandidate(input, pull, run, proofs.get(run.id), now);
    if (result.decision === 'reuse') break;
  }
  return result;
}

function githubReader(repository, token, fetchImpl, requestTimeoutMs, overallTimeoutMs) {
  const deadline = performance.now() + overallTimeoutMs;
  async function get(path, query = {}) {
    const url = new URL(`https://api.github.com/repos/${repository}/${path}`);
    url.search = new URLSearchParams(query).toString();
    const started = performance.now();
    const budget = Math.min(requestTimeoutMs, deadline - started);
    if (budget <= 0) throw new Error('GitHub read deadline exceeded');
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('GitHub read deadline exceeded'));
        }, Math.ceil(budget));
      });
      const request = async () => {
        const response = await fetchImpl(url.toString(), {
          headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal
        });
        if (!response.ok) throw new Error('GitHub metadata unavailable');
        return { body: await response.json(), link: response.headers.get('link') };
      };
      const result = await Promise.race([timeout, request()]);
      if (performance.now() > started + budget) throw new Error('GitHub read deadline exceeded');
      return result;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  async function list(path, key, query) {
    const rows = [];
    const ids = new Set();
    const perPage = 100;
    let total;
    for (let page = 1; page <= 5; page++) {
      const { body, link } = await get(path, { ...query, per_page: String(perPage), page: String(page) });
      const batch = key ? body?.[key] : body;
      if (!Array.isArray(batch) || batch.length > perPage) throw new Error('Invalid GitHub listing');
      if (key) {
        total ??= body.total_count;
        if (!Number.isSafeInteger(total) || total < 0 || total !== body.total_count) throw new Error('Incomplete GitHub listing');
      }
      for (const row of batch) {
        if (!validId(row?.id) || ids.has(row.id)) throw new Error('Ambiguous GitHub listing');
        ids.add(row.id);
        rows.push(row);
      }
      // Never follow a server-provided URL. Only the presence of a next link is used.
      const hasNext = link?.split(',').some((entry) => /;\s*rel="next"(?:\s*;|\s*$)/.test(entry));
      if (total !== undefined && rows.length > total) throw new Error('Inconsistent GitHub listing');
      if (!hasNext && (total === undefined || rows.length === total)) return rows;
      if (!batch.length || rows.length === total) throw new Error('Inconsistent GitHub listing');
    }
    throw new Error('GitHub listing page limit exceeded');
  }

  return { get, list };
}

/** Fetch only GitHub metadata and return the decision before applying the rollout switch. */
export async function evaluateBrowserReuse(input, {
  token, fetchImpl = globalThis.fetch, now = Date.now, requestTimeoutMs = 3_000, overallTimeoutMs = 15_000
} = {}) {
  const invalid = contextProblem(input);
  if (invalid) return full(invalid);
  if (typeof token !== 'string' || !token) return full('missing-token');
  try {
    const api = githubReader(input.repository, token, fetchImpl, requestTimeoutMs, overallTimeoutMs);
    const pulls = await api.list(`commits/${input.sha}/pulls`);
    const { pull, problem: pullProblem } = selectPull(input, pulls, now());
    if (pullProblem) return full(pullProblem);
    const shas = [...new Set([input.sha, ...(pull ? [pull.head.sha] : [])])];
    async function runsForSha(sha) {
      const rows = await api.list('actions/workflows/build.yml/runs', 'workflow_runs', { head_sha: sha });
      if (rows.some((run) => run.head_sha !== sha)) throw new Error('Unexpected GitHub run SHA');
      return rows;
    }
    const listRuns = async () => (await Promise.all(shas.map(runsForSha))).flat();
    const runs = await listRuns();
    const { selected, problem } = selectRuns(input, pull, runs, now());
    if (problem) return full(problem);

    const proofs = new Map();
    for (const run of selected) {
      const path = `actions/runs/${run.id}`;
      const jobs = await api.list(`${path}/attempts/${run.run_attempt}/jobs`, 'jobs');
      const proof = { jobs };
      proofs.set(run.id, proof);
      if (checkJobs(input, pull, run, jobs, now()).problem) continue;
      proof.commit = (await api.get(`git/commits/${run.head_sha}`)).body;
      if (proof.commit?.sha !== run.head_sha || !matches(shaPattern, proof.commit.tree?.sha)) throw new Error('Invalid GitHub commit');
      if (proof.commit.tree.sha !== input.tree) continue;
      if (run.event === 'pull_request') {
        proof.compare = (await api.get(`compare/${pull.base.sha}...${pull.head.sha}`)).body;
        if (!Number.isSafeInteger(proof.compare?.behind_by) || proof.compare.behind_by < 0) throw new Error('Invalid GitHub comparison');
        if (proof.compare.behind_by !== 0) continue;
      }
      proof.artifacts = await api.list(`${path}/artifacts`, 'artifacts');
      if (assessCandidate(input, pull, run, proof, now()).decision === 'reuse') break;
    }

    const result = decideBrowserReuse(input, { pulls, runs, proofs }, now());
    if (result.decision === 'full') return result;

    // An attempt may be re-run, or another run may complete, while evidence is read.
    const refreshed = await listRuns();
    const { selected: current, problem: refreshProblem } = selectRuns(input, pull, refreshed, now());
    if (refreshProblem) return full(refreshProblem);
    if (current.length !== selected.length || current.some((run, i) => run.id !== selected[i].id
      || run.run_attempt !== selected[i].run_attempt)) return full('candidate-runs-changed');
    return decideBrowserReuse(input, { pulls, runs: refreshed, proofs }, now());
  } catch {
    return full('github-metadata-unavailable');
  }
}

export function applyBrowserReuseSwitch(wouldBe, setting) {
  return wouldBe.decision === 'reuse' && setting !== 'on' ? full('reuse-disabled') : wouldBe;
}

async function main(env) {
  const input = {
    repository: env.GITHUB_REPOSITORY,
    eventName: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
    runId: parseId(env.GITHUB_RUN_ID),
    runAttempt: parseId(env.GITHUB_RUN_ATTEMPT),
    inventorySha256: env.INVENTORY_SHA256,
    tree: ''
  };
  if (contextProblem(input) === 'invalid-checkout') {
    try {
      const [head, tree] = execFileSync('git', ['rev-parse', 'HEAD', 'HEAD^{tree}'], {
        encoding: 'utf8', timeout: 3_000, maxBuffer: 1024, stdio: ['ignore', 'pipe', 'ignore']
      }).trim().split('\n');
      if (head === input.sha) input.tree = tree;
    } catch { /* Missing local evidence runs the full matrix. */ }
  }

  const wouldBe = await evaluateBrowserReuse(input, { token: input.eventName === 'push' ? env.GH_TOKEN : undefined });
  const result = applyBrowserReuseSwitch(wouldBe, env.CI_BROWSER_REUSE);
  const output = `decision=${result.decision}\nreason=${result.reason}\nsource_url=${result.sourceUrl}\n`;
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, output);
  else process.stdout.write(output);
  if (env.GITHUB_STEP_SUMMARY) {
    const source = wouldBe.sourceUrl ? ` (${wouldBe.sourceUrl})` : '';
    await appendFile(env.GITHUB_STEP_SUMMARY, `Browser matrix: **${result.decision}** (${result.reason}).\n\nWould-be decision: **${wouldBe.decision}** (${wouldBe.reason})${source}.\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.env).catch(() => {
    console.error('Could not write the browser matrix decision.');
    process.exitCode = 1;
  });
}

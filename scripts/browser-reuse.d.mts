export interface BrowserReuseInput {
  repository: string;
  eventName: string;
  ref: string;
  sha: string;
  runId: number;
  runAttempt: number;
  tree: string;
  inventorySha256: string;
}

export type BrowserReuseDecision =
  | { decision: 'full'; reason: string; sourceUrl: '' }
  | { decision: 'reuse'; reason: string; sourceUrl: string };

export interface BrowserReuseEvidence {
  pulls: readonly unknown[];
  runs: readonly unknown[];
  proofs: ReadonlyMap<number, {
    jobs: readonly unknown[];
    commit?: unknown;
    compare?: unknown;
    artifacts?: readonly unknown[];
  }>;
}

export function decideBrowserReuse(input: BrowserReuseInput, evidence: BrowserReuseEvidence, now: number): BrowserReuseDecision;
export function evaluateBrowserReuse(input: BrowserReuseInput, options?: {
  token?: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  requestTimeoutMs?: number;
  overallTimeoutMs?: number;
}): Promise<BrowserReuseDecision>;
export function applyBrowserReuseSwitch(wouldBe: BrowserReuseDecision, setting?: string): BrowserReuseDecision;

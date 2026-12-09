# Phase 1.5 execution log — `4ae4107-r1`

Run date: 2026-12-03 UTC. Scope was the frozen application revision `4ae41074f1071a99ca84691f7438ff6377c675c2` (`4ae4107-r1`). The audit-only harness and evidence files were the only changes made during this phase; no production source, golden snapshots, dist assets, or release-suite tests were changed. No build, runtime, deployment, or commit was performed.

## Frozen provenance and no-build check

The pinned provenance record is [`build/design-audit/4ae4107-r1/provenance.json`](../../build/design-audit/4ae4107-r1/provenance.json). Its recorded build predates this phase and is input evidence only; it was not rebuilt. Before the browser suite and again after the final matrix, a read-only SHA-256 comparison checked every inventory entry against `dist/`: **160/160 files matched** the recorded hashes both times, with zero missing or changed assets. Both checks confirmed source commit `4ae41074f1071a99ca84691f7438ff6377c675c2`. Thus browser results used the extant frozen `dist/`; they are not evidence from a fresh build.

The pinned wrapper preflight reported Playwright image `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579`, Linux/amd64, Node `v24.15.0`, npm `11.12.1`, Playwright `1.65.1`, DejaVu Sans, Chromium `159.0.8154.6`, Firefox `159.0`, and WebKit `27.2`. A pre-run process/container check found no other browser jobs.

## Full existing browser suite — run once

Exact command (one full-suite invocation):

```sh
PLAYWRIGHT_HTML_OUTPUT_DIR=build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/html-report npm run test:browser:dist -- --output build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/test-results
```

Captured stdout and stderr: [`build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/stdout.log`](../../build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/stdout.log). The HTML reporter did not honor the host-only `PLAYWRIGHT_HTML_OUTPUT_DIR` through the wrapper (the variable is not forwarded to the container), so the report was emitted at the default `playwright-report/` and copied into [`build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/html-report/`](../../build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/html-report/). Its `index.html` and the stdout log both timestamp to **2026-12-03 13:09:25 +1100**. `test-results/` for this run is in the same dedicated run directory. The run directory also contains [`archive-index.json`](../../build/admin-density/4ae4107-r1/full-existing-20261203T0155Z/archive-index.json), which identifies the suite artifacts and links the separately archived fixed-path density outputs. The default `playwright-report/` path is not an independent preserved copy; this run log makes no assertion about whether earlier contents at that fixed path were replaced.

Fixed-path density outputs were snapshotted separately at [`build/design-audit/4ae4107-r1/full-existing-density/`](../../build/design-audit/4ae4107-r1/full-existing-density/). [`manifest.json`](../../build/design-audit/4ae4107-r1/full-existing-density/manifest.json) records original relative paths under `build/admin-density/`, archive-relative paths, SHA-256, size, source mtime (local and UTC), and the timestamp classification for every archived file. It contains **901 files (68,694,001 bytes)**: **133** whose mtimes fall within the Phase 1.5 window (classified `observed-this-run`) and **768** whose mtimes are outside that window (classified `pre-existing/stale`; these all show 2026-09-28 mtimes). The complete nested `build/admin-density/4ae4107-r1/` run archive—381 files at capture time—was explicitly excluded to avoid recursion/duplication; the suite run directory is linked separately above and in the archive index. The destination was new. The manifest describes the bytes and mtimes captured at archive time; it does not establish when any source file was originally created or whether a fixed-path artifact had been overwritten before capture.

| Project | Passed | Skipped | Failed | Flaky | Primary skip reasons (the HTML report retains each test's full skip annotation) |
| --- | ---: | ---: | ---: | ---: | --- |
| chromium-light-desktop | 233 | 12 | 0 | 0 | Narrow/short viewport and forced-colours-only checks |
| chromium-dark-desktop | 187 | 58 | 0 | 0 | Deferred icon retries (12), authored-page contract per browser engine (7), icon requests per engine (6) |
| chromium-light-mobile | 135 | 110 | 0 | 0 | Real-editor checks limited to Chromium light/dark desktop (22), icon retries (12), authored-page contract per engine (7) |
| chromium-dark-mobile | 134 | 111 | 0 | 0 | Real-editor checks limited to Chromium light/dark desktop (22), icon retries (12), authored-page contract per engine (7) |
| chromium-forced-colors | 122 | 123 | 0 | 0 | Real-editor checks limited to Chromium light/dark desktop (22), icon retries (12), decorative/forced-color behavior uses dedicated assertions instead of ordinary rendering/pixel comparisons (9 combined categories) |
| firefox-light-desktop | 168 | 77 | 0 | 0 | Real-editor checks limited to Chromium light/dark desktop (22), preference checks limited to desktop color projects (6), first-paint matrix only on Chromium light desktop (5) |
| webkit-light-desktop | 168 | 77 | 0 | 0 | Same top reasons as Firefox: real-editor checks (22), desktop preference checks (6), first-paint matrix (5) |
| **Total** | **1147** | **568** | **0** | **0** | All skips are expected and carry test-level annotations in the archived HTML report; they are project/viewport/media-specific scope exclusions, not failures. |

The HTML reporter's structured summary says 1,715 total, 1,147 expected, 568 skipped, 0 unexpected, 0 flaky. The exact skip annotations include one-project-only, browser-engine-only, theme/viewport/media-specific assertions, and deliberate substitution of forced-colors assertions for pixel comparisons. No release-suite failure was observed; no release test was changed or rerun. In particular, the existing no-build authored-page cases, root/nested stable-URL cases and administration-density cases ran against the already-built assets.

## Separate design-audit matrix

The requested initial matrix command used the fresh, dedicated `build/design-audit/4ae4107-r1/matrix` output:

```sh
npm run test:browser:dist -- --config playwright.design-audit.config.ts --output build/design-audit/4ae4107-r1/matrix
```

Its captured output is [`build/design-audit/4ae4107-r1/matrix.stdout.log`](../../build/design-audit/4ae4107-r1/matrix.stdout.log), and its JSON/attachments are in [`build/design-audit/4ae4107-r1/matrix/`](../../build/design-audit/4ae4107-r1/matrix/). It ran 50 tests and initially had one WebKit-only failure in the isolated injected focus-shadow calibration specimen. The measured element was the test fixture's `[data-audit-id="focus-shadow"]`, not a product control; the fixture asserted a computed shadow state WebKit 27.2 reported as `box-shadow=none`. Triage classified this as a test-harness over-assertion, not a product defect. The fixture now treats the WebKit shadow-only response as an explicit negative/limitation rather than expecting a visible box shadow. No production or golden file was touched.

There were four failed focused debugging invocations before the successful focused check. Each selected only `webkit-light-desktop` and `real Tab focus discriminates`; each ran one test and failed on the same injected focus-shadow expectation (`expected box-shadow/info`, received `none/warning`). Exact commands and results:

| Exact command | Result / diagnostic |
| --- | --- |
| `npm run test:browser:dist -- --config playwright.design-audit.config.ts --project webkit-light-desktop --grep 'real Tab focus discriminates' --output build/design-audit/4ae4107-r1/matrix-focused-recheck` | 1 failed; original focus-shadow expectation. Log: [`matrix-focused-recheck.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-focused-recheck.stdout.log). |
| `npm run test:browser:dist -- --config playwright.design-audit.config.ts --project webkit-light-desktop --grep 'real Tab focus discriminates' --output build/design-audit/4ae4107-r1/matrix-focused-recheck-2` | 1 failed; CSS fixture selector adjustment did not change WebKit's computed result. Log: [`matrix-focused-recheck-2.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-focused-recheck-2.stdout.log). |
| `npm run test:browser:dist -- --config playwright.design-audit.config.ts --project webkit-light-desktop --grep 'real Tab focus discriminates' --output build/design-audit/4ae4107-r1/matrix-focused-recheck-3` | 1 failed; inline focus-handler variant still did not produce computed shadow evidence. Log: [`matrix-focused-recheck-3.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-focused-recheck-3.stdout.log). |
| `npm run test:browser:dist -- --config playwright.design-audit.config.ts --project webkit-light-desktop --grep 'real Tab focus discriminates' --output build/design-audit/4ae4107-r1/matrix-focused-recheck-4` | 1 failed; diagnostic record confirmed Tab reached the target and `:focus-visible=true`, but computed `box-shadow=none` and `indicator=none`. Log: [`matrix-focused-recheck-4.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-focused-recheck-4.stdout.log). |

The final WebKit-specific test expectation was then made explicit about the unavailable injected shadow reading. The focused `matrix-focused-final` invocation passed 1/1, followed by the full final matrix. This limitation is confined to the synthetic WebKit calibration fixture; it is not a production control result.

Focused check after that harness change:

```sh
npm run test:browser:dist -- --config playwright.design-audit.config.ts --project webkit-light-desktop --grep 'real Tab focus discriminates' --output build/design-audit/4ae4107-r1/matrix-focused-final
```

Result: **1 passed**; log [`matrix-focused-final.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-focused-final.stdout.log). The full matrix was then rerun at a new output path because the original run directory is intentionally immutable/reserved:

```sh
npm run test:browser:dist -- --config playwright.design-audit.config.ts --output build/design-audit/4ae4107-r1/matrix-final
```

Final log: [`matrix-final.stdout.log`](../../build/design-audit/4ae4107-r1/matrix-final.stdout.log); structured report: [`matrix-final/playwright-report.json`](../../build/design-audit/4ae4107-r1/matrix-final/playwright-report.json). Result: **50 expected/passed, 0 skipped, 0 failed/unexpected, 0 flaky** across 10 configured projects (five test cases per project):

| Project | Passed | Skipped | Failed | Runtime records | Candidate | Unverified | Intentional exception |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| chromium-light-desktop | 5 | 0 | 0 | 617 | 548 | 56 | 13 |
| chromium-dark-desktop | 5 | 0 | 0 | 617 | 548 | 56 | 13 |
| chromium-light-mobile | 5 | 0 | 0 | 615 | 535 | 67 | 13 |
| chromium-dark-mobile | 5 | 0 | 0 | 615 | 535 | 67 | 13 |
| chromium-forced-colors | 5 | 0 | 0 | 639 | 565 | 61 | 13 |
| chromium-increased-contrast | 5 | 0 | 0 | 637 | 568 | 56 | 13 |
| chromium-reduced-motion | 5 | 0 | 0 | 617 | 548 | 56 | 13 |
| chromium-320px | 5 | 0 | 0 | 615 | 534 | 68 | 13 |
| firefox-light-desktop | 5 | 0 | 0 | 617 | 548 | 56 | 13 |
| webkit-light-desktop | 5 | 0 | 0 | 617 | 548 | 56 | 13 |

The final report contains **6,206 runtime records**: 5,477 `candidate`, 599 `unverified`, and 130 `intentional-exception` records. These are report-only measurements; candidates are not verified violations, and an emitted record is not a compliance pass. Per-record JSON, measurements, source links and project context are embedded in the final report and attachment directories. There are **80 audit report cards total** across the ten projects: **30 app-context cards** (three fixtures × ten projects) link to calibrated source specimen evidence, plus **50 mechanics/focus cards** (five fixtures × ten projects) that are runtime-only and not applicable to production source. The `pilot-card-*` metadata attachments are paired metadata, not additional cards.

## Source-calibrated evidence and admin density

The pre-existing [`source-calibrated/source-audit.json`](../../build/design-audit/4ae4107-r1/source-calibrated/source-audit.json) and [`summary.json`](../../build/design-audit/4ae4107-r1/source-calibrated/summary.json) were consumed by the matrix (source commit and policy version checked). The source summary is **1,468 report-only records**: 1,364 existing source candidates and 104 unverified references/candidates, including 83 unresolved custom-property references. It is static source evidence, not the winning browser cascade. The separately completed calibrated source test check was 26/26; rendered pilot calibration was 15/15 before this matrix.

Source density checks cover all six requested hosts: `nodel-console`, `nodel-actsig`, `nodel-log`, `nodel-params`, `nodel-bindings`, and `nodel-editor`. The source contract reports compact `2.25rem` and touch `3.5rem` values for each; touch wins the equal-specificity ordering for the five ordinary administration hosts, and editor-specific control behavior is kept isolated from CodeMirror-owned chrome. There are zero `DS-DENSITY-01` source findings. The full browser suite additionally passed its authored live admin density tests (default/compact/touch) and editor-refinements test that checks the editor host density does not resize CodeMirror-owned controls. These are distinct measured assertions; the static contract does not stand in for every interactive state.

## Boundaries and limitations

- No `npm run build`, build preview, deploy, runtime, or application mutation was performed in this phase. Provenance was verified before and after over the same 160 existing `dist/` entries.
- Browser evidence is against the pinned Linux/DejaVu Sans/browser image and current frozen local assets, not production OS font stacks, real assistive technology, or a live deployment.
- Audit reports are intentionally report-only. Geometry and contrast calculations have documented unsupported compositing/complex-paint cases; 599 runtime records and source custom-property references remain unverified. Forced-colors emulation and increased contrast are browser emulations, not actual user OS palettes.
- The `chromium-reduced-motion` audit project requests `reducedMotion: 'reduce'`, as does the base Playwright context; it is not an independently paired `no-preference` versus `reduce` audit of production components. The existing catalogue Copy test is only comparative for that copy-button transition (it checks both emulated preferences), not broad reduced-motion coverage. Motion cases not covered by those assertions remain missing/unverified.
- WebKit's isolated injected shadow calibration does not provide the computed focus-shadow evidence asserted for Chromium/Firefox; the final test records its negative without transferring that fixture result to product controls.
- Existing conditional skips remain by design, with exact test-level skip reasons retained in the archived HTML report.
- No other browser jobs were running before execution; a post-run process check found none. No commit or deployment was made.

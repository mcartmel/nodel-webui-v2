# Design compliance audit — proposal

**Status:** historical audit proposal. Development-only source and browser collectors have since run in report-only mode; proposed policy gates are not adopted. See the [execution log](design-audit/run-log.md) for the implemented scope and [closeout](design-audit/closeout.md) for residual gaps and manual results.

**Frozen review baseline (2026-12-03):** source/build commit `4ae41074f1071a99ca84691f7438ff6377c675c2`, run `4ae4107-r1`. Exact SHA256 hashes for all 160 files in the existing `dist/`, the `browser-test-environment.json` policy and actual successful `npm run test:browser:preflight` output are recorded in ignored `build/design-audit/4ae4107-r1/provenance.json`. This records baseline preparation only; it does not imply that browser suites or the proposed audit tooling ran.

This proposal accompanies [DESIGN.md](../DESIGN.md) and the [design assessment](design-assessment.md). It extends existing Playwright, PostCSS, Tailwind and component-contract infrastructure; it does not add a UI framework, a runtime stylesheet, an authored-page build requirement or an automatic redesign.

## 1. What exists today

### Browser matrix

`playwright.config.ts:7-80` defines these projects:

| Project | Browser | Theme / device | Viewport |
| --- | --- | --- | --- |
| `chromium-light-desktop` | Chromium | Light | 1440×1000 |
| `chromium-dark-desktop` | Chromium | Dark | 1440×1000 |
| `chromium-light-mobile` | Chromium | Light, mobile/touch | 390×844 |
| `chromium-dark-mobile` | Chromium | Dark, mobile/touch | 390×844 |
| `chromium-forced-colors` | Chromium | Forced colors | 1440×1000 |
| `firefox-light-desktop` | Firefox | Light | 1440×1000 |
| `webkit-light-desktop` | WebKit | Light | 1440×1000 |

The config uses four local workers, one CI worker, `fullyParallel: false`, and Vite preview on port 4173. Screenshot defaults are CSS scale, hidden caret, disabled animations, threshold 0.1 and at most 150 differing pixels. Individual tests can override tolerances or skip projects. Default context preferences request reduced motion; that request and disabled screenshot animations do not prove application CSS respects the preference.

The supported wrapper is `npm run test:browser:dist -- <spec-or-path> --workers=1`. It uses the pinned browser environment described in `docs/architecture.md:264-281` and `browser-test-environment.json`. Keep the pinned Linux AMD64 image, selected Node executable and locked test-font configuration; do not substitute an ad-hoc local browser for baseline approval.

### Existing checks to reuse, not replace

| Files | Existing purpose / useful assertions |
| --- | --- |
| `e2e/admin-control-density.spec.ts` | Raw and rendered admin controls; default/compact/touch; 320px containment, checkbox geometry, focus/error/disabled behavior and public-control isolation |
| `e2e/editor-refinements.spec.ts` | Toolbar alignment, touch layout, unchanged CodeMirror metrics/state, import retry, drag/drop and targeted accessibility |
| `e2e/theme-acceptance.visual.spec.ts` | Populated Activity/Config screenshots in Chromium light/dark desktop/mobile |
| `e2e/catalogue.visual.spec.ts` | Representative control variants, states, dialogs, toasts, media/QR/readout geometry and forced-color behavior |
| `e2e/catalogue.accessibility.spec.ts` | Axe on selected catalogue routes; control/text contrast, inactive marks, edge rings and solid-button rest/hover/press contrast |
| `e2e/theme-preferences.spec.ts` | Theme bootstrap/switching and selected increased-contrast behavior |
| `e2e/node-list.visual.spec.ts`, `add-node.visual.spec.ts`, `bindings-workbench.spec.ts` | Real administration layouts, disclosures, lookup and workbench states |
| `e2e/viewport-page-layout.spec.ts`, `column-child-fill.spec.ts`, `control-layout-parity.spec.ts` | Fill/allocation, equal geometry, responsive layout, footer reservation and overflow/focus reachability |
| `e2e/modal-focus.spec.ts`, `connectivity.spec.ts` | Modal focus, recovery and presentation boundaries |
| `e2e/authored-page-contract.spec.ts`, `authored-administration-contract.spec.ts` | Static root/nested authored pages using stable assets, lazy insertions, no source imports and representative administration geometry |
| `e2e/release-cross-browser.spec.ts` | Representative Firefox/WebKit behavior and visuals |
| Catalogue runtime/reference/navigation/quickstart/code-copy tests | Closed-loop demos, contract-derived reference, copied markup and progressive enhancement |
| `test/admin-control-density.test.ts`, `test/nodel-theme.test.ts`, `test/vite-config.test.ts` | Source/fixture contracts, theme behavior and stable artifact naming; not a full built-CSS audit |
| `scripts/audit-visual-baselines.mjs` | Counts six retired RGB colors in existing Linux PNGs; candidates at 32+ opaque pixels require review |

The baseline-color audit was run during this assessment and reported no candidates at that threshold. **No browser suite, new screenshot comparison or comprehensive compliance audit was run.** The existing tests above were inspected, not certified passing.

### Gaps

- No shared policy ties every semantic primitive/component/state to an expected design role and an executable assertion.
- Existing checks enforce minimum contrast only. Nothing detects excessive boundary weight, saturation, emphasis, nesting or theme imbalance; see §5A.
- Source string/regex assertions are useful contracts but do not resolve Tailwind `@apply`, CSS layers, selector specificity, custom-property inheritance or generated runtime classes.
- Runtime geometry and contrast checks are targeted, not an inventory of all visible controls and all states. Screenshots can preserve an existing inconsistency.
- The seven projects are not a full browser×theme×density×state Cartesian product. Firefox/WebKit dark coverage and dedicated text-zoom/motion coverage must be stated explicitly rather than inferred.
- Forced-color and high-contrast checks require semantic assertions as well as appearance inspection. System-color rendering is not ordinary hex-palette matching.
- Some browser specs write density evidence under `build/admin-density`; others require generated bundle evidence. Browser tests are not filesystem-read-only merely because they do not modify source.
- PNG snapshot files are not indexed as code. Neither the graph nor this assessment establishes complete snapshot-matrix coverage.

## 2. Proposed architecture

Use three complementary layers with a common rule ID, separate evidence and separate pass/fail status:

1. **Source policy:** deterministic analysis of CSS and template class usage.
2. **Browser policy:** computed styles, semantic state and actual rendered geometry against exact built assets.
3. **Visual regression:** reviewed screenshots for hierarchy, composition and rendering differences that cannot be reduced to scalar checks.

Do not make a pixel-baseline pass imply policy compliance, an AST pass imply a correct cascade, or an axe pass imply accessibility certification.

### Suggested development-only files (not created)

- `design/policy.json`: versioned values, roles, state coverage and rule severity, reviewed against DESIGN.md.
- `design/exceptions.json`: bounded intentional exceptions and temporary deviations.
- `scripts/audit-design-source.mjs`: PostCSS/source audit and machine-readable reporting.
- `e2e/design-compliance.spec.ts`: computed-style and state audit using existing projects/fixtures.
- `e2e/fixtures/design-compliance.html`: optional static, **non-Vite-input** fixture for missing primitive combinations; prefer extending existing test fixture composition first.

These are proposed names, not existing commands or contracts. The component inventory should consume the canonical component-contract modules/artifact rather than duplicate their attributes and enums. The policy stores design expectations only.

## 3. CSS and template source analysis

### Inputs and boundaries

Start at `src/styles.css` and follow its explicit local imports in order. Inspect `tailwind.config.ts`, core HTML pages, component/schema templates and relevant editor/chart styling adapters. Use a positive production scope. Exclude `src/experiments/**`, experimental topology pages/configuration, `experiments/**`, Konva test fixtures, generated assets, dependencies and output directories. Do not walk the entire dirty worktree and then guess what belongs to the design system.

Use existing PostCSS to retain selector, declaration, `@layer`, media/supports conditions and source locations. Resolve the existing Tailwind configuration and expand `@apply` in memory when checking actual utility values; this must not rebuild or overwrite `dist/`. Template analysis should use TypeScript syntax and bounded static string extraction where appropriate. Dynamic class/value construction is an explicit unresolved item, not silently ignored or executed.

### Proposed rule set

| Rule | Check | Initial severity |
| --- | --- | --- |
| `DS-TOKEN-01` | Valid declared/contractual `--nodel-*` references, channel versus full-color usage, valid fallback chain | Error for proven invalid reference; unresolved runtime assignments need review |
| `DS-COLOR-01` | Raw color values outside token definitions, content/visualization/editor exceptions; prefer named utility roles | Warning on existing use; error for newly introduced unapproved uses after adoption |
| `DS-SPACE-01` | Approved gap/padding/margin roles, including 2/6/10px optical values and functional geometry exceptions | Report-only initially |
| `DS-TYPE-01` | Size/line-height/weight role combinations, not font-size alone | Report-only initially |
| `DS-SHAPE-01` | Standard shell radius and stroke roles; preserve directional/circular geometry exceptions | Warning |
| `DS-ELEVATION-01` | Passive surfaces flat; floating/tactile roles and raw shadow duplicates identified | Warning |
| `DS-DENSITY-01` | Exactly six eligible host scopes, touch precedence, editor-owned boundary, no wrapper-wide override | Error for regression of existing contract |
| `DS-STATE-01` | Required selectors/variants have an explicit or inherited state strategy; identify unguarded disabled hover/press rules | Candidate report, not automatic accessibility verdict |
| `DS-MEDIA-01` | Motion/contrast/forced-color coverage and narrow `forced-color-adjust` exceptions | Candidate report, browser confirmation required |
| `DS-SCOPE-01` | Unexpected global overrides, new `!important`, duplicated conflicting declarations, unsupported semantic exports | Error for new unreviewed scope/API expansion; otherwise review |

Do not flag valid CSS fallback declarations (for example `vh` followed by `dvh`) as conflicting duplicates. Do not flag an intentional `none` shadow token as a dead or broken style. Custom properties may be declared by runtime code, component attributes, authored overrides or fallback chains; a stylesheet-only declaration inventory is insufficient.

Raw color detection must distinguish actual CSS colors from SVG path data, QR/media payloads, screenshots, test expectations and authored examples. Exceptions may be property-specific; “this whole file uses geometry” is not permission for unrelated literal text colors.

### Output

Stable JSON plus a concise human summary. Each record contains rule, severity, classification (`existing`, `new`, `intentional-exception`, `unverified`), path/line, selector, layer/media context, property, observed value, expected role, explanation and exception ID. Sort deterministically; include source revision, policy version and analysis limitations. Never rewrite source to pass.

## 4. Browser compliance audit

### Preconditions

- Require an existing, explicitly selected build with stable JS/CSS and component descriptor present. Verify its inventory/hash and record provenance; do not test a stale `dist/` as if it represents current source.
- Use the existing container/browser/font wrapper. Reuse deterministic REST fixtures, catalogue memory runtime and authored-page serving helpers. No live node actions, writes or production endpoints.
- Isolate test artifacts under a dedicated output directory. Preserve prebuilt release assets unchanged; use inventory checks before/after the audit.
- Wait for relevant definitions, fixtures, fonts, layout and explicit ready conditions. Freeze controllable time/signal values; avoid arbitrary sleeps and masking the controls being assessed.

### Coverage plan

Maintain a manifest with **component/primitive × role/variant × state × project**. Every canonical public/core visual family needs a mapped fixture or a documented missing case. A nonvisual component is marked nonvisual, not assigned a meaningless screenshot. Report `covered`, `not-applicable`, `excepted`, `unverified` and `missing` separately; skipped tests must not inflate compliance percentages.

| Set | Run on | Purpose |
| --- | --- | --- |
| Tokens and primitives | Chromium light/dark desktop | Complete default semantic roles and state inventory |
| Admin controls | Both densities on all six hosts; Chromium light/dark | Existing 36/56px contract, dynamic schema controls, editor boundaries |
| Touch/reflow | Chromium light/dark mobile; targeted 320px and breakpoint-edge viewports | Hit regions, clipping, wrapping, menus, stacked bindings, safe areas |
| Forced colors | Existing Chromium forced-colors project; light and dark system color-scheme emulation where supported | Visible boundaries, selected states and every actual keyboard focus target |
| Increased contrast / motion | Targeted Chromium contexts with explicit feature checks | Full cascade under `prefers-contrast: more` and reduced-motion versus no-preference |
| Cross-browser sentinel set | Existing Firefox/WebKit light projects | Native controls, focus, fonts, scroll, geometry and stable authored assets |
| Additional engine dark checks | Proposed targeted contexts after initial audit | Close current theme gaps without pretending to run every state everywhere |
| No-build | Root/nested static fixtures, initial and inserted components | Same published CSS/classes/contract without page-specific compilation |

### Measurements and assertions

1. **Geometry:** read `getBoundingClientRect()`, computed box sizing, min-block-size, padding, border and line height. On the default-font single-line fixture, compare expected density and same-row centers/edges within 1 CSS pixel; use up to 0.5px tolerance for scalar rounding. Do not lower accessibility minima through tolerance. In enlarged/wrapped content, assert minima and no clipping rather than exact heights.
2. **Targets:** inspect the actual interactive DOM node or associated label, including clipping, overlays, pointer-events and hit testing. Distinguish a 16px checkbox glyph from its label target. For undersized AA targets, evaluate the precise WCAG spacing/exception rule; keep the stricter Nodel touch recommendation a separate result. Circular/transformed targets require more than bounding-box dimensions.
3. **Alignment/overflow:** compare peers in an intentionally grouped row, not unrelated controls across a page. Assert local/card/viewport containment and access to trailing actions. Allow approved editor/log/table scroll regions; do not whitelist all horizontal overflow.
4. **Typography:** capture family, size, line-height, weight, letter spacing and text role. Compare resolved `rem` values under the fixture root size. Preserve platform font differences and content-specific type. Add long labels, identifiers, values and empty/error content.
5. **Colors:** resolve text/icon/fill/border against the actual ancestor backdrop, alpha and opacity chain. Handle solid-button brightness filters. Limit automated ratios to supported compositing; gradients, image backdrops, masks and complex blend/filter cases report **unverified/manual review**, never a pass based on the nearest background-color. Separate decorative border tests from required non-text contrast.
6. **States:** use real focus and pointer events (including pointer-down before release), actual disabled/read-only properties and existing fixture state transitions. Test selected+focus, error+focus, disabled+hover and busy+focus combinations. Do not satisfy an interaction check merely by injecting a CSS class.
7. **Focus:** tab to all representative focus targets, test ring/outline visibility against adjacent colors, clipping and overlay obstruction. Check focus restoration from dialogs/menus and dynamic removal. In forced colors use system-color probes and visible outlines; a nonzero box-shadow in ordinary mode is insufficient.
8. **Motion:** assert computed transition/animation behavior and observable changes under both motion preferences. Screenshot animation suppression is not evidence. Check theme switch/thumb, public toggle thumb (explicit 160ms transitions), disclosure icons, fader motion and catalogue Copy feedback independently.
9. **Semantics:** retain axe and role/name/checked/expanded/disabled assertions, but add keyboard/manual review where automation cannot establish meaning. Test that status is not conveyed only by color.
10. **Reflow/text scaling:** test 320px layout and 200% text enlargement separately from a representative real-browser 400% zoom check. Device scale factor and CSS `zoom` are not equivalent proof of browser zoom or text-only enlargement.

Example diagnostic, illustrative only:

```text
DS-SIZE-01 | measured-deviation | chromium-light-desktop
fixture: standalone semantic field + button / state: rest
target: search input .nodel-field
observed: 38 CSS px; proposed role: standard single-line control >= 44 CSS px
source candidate: src/styles/30-semantic-surfaces.css (.nodel-field)
note: outside eligible admin hosts; proposal not yet an adopted failure gate
```

Attach route, selector/accessible name, theme, density, state, actual/expected values, screenshot crop and trace when relevant. A stylesheet selector inferred from a computed style is a candidate source, not necessarily the winning cascade declaration; report uncertainty honestly.

## 5. Visual regression and human review

Keep existing baselines and curated state galleries. Add narrowly targeted comparison captures for approved changes rather than screenshotting every permutation. Review light/dark side by side; include dense administration and a composed touch page. Preserve the pinned font/environment and record any per-engine threshold exception.

Never auto-update screenshots in the audit job. Do not increase `maxDiffPixels` to hide a geometric regression. The retired-color PNG script remains a narrow maintenance check, not a substitute for contrast or design compliance.

Manual review remains necessary for visual hierarchy, perceived alignment of mixed icon sets, authored-image contrast, assistive-technology behavior, native OS pickers, real high-contrast palettes and browser text/zoom behavior. A report must name these outstanding checks rather than claim total coverage.

## 5A. Aesthetic consistency guardrails

Existing checks enforce **minimums** (3:1 boundaries, 4.5:1 text) and freeze approved screenshots. Nothing currently detects a UI becoming *heavier, louder or more fragmented* while still passing. These guardrails add measurable proxies for the aesthetic bands in [DESIGN.md §3.3](../DESIGN.md#33-aesthetic-principles-and-target-bands). They are proposals, report-only at first, and do not replace human judgment.

### Automated proxies

| Rule | Measurement | Where |
| --- | --- | --- |
| `DS-AES-BOUNDARY` | Rendered control-boundary contrast within the approved band (initially 3.0–3.8:1) on the weakest actual surface, per theme; decorative hairlines within 1.3–2.1:1. Report above-band as a warning, below-band as the existing failure | Extend the boundary fixture in `e2e/catalogue.accessibility.spec.ts:315-423` with an upper bound and subtle-surface samples |
| `DS-AES-CHROMA` | OKLCH lightness/chroma of every semantic fill token per theme: chroma ceiling, danger-to-accent ratio, cross-theme chroma delta, warning hue range | Source audit from resolved token values; no browser needed |
| `DS-AES-NEUTRAL` | Neutral surface/border/text tokens have near-zero chroma | Source audit |
| `DS-AES-EMPHASIS` | Count enabled solid-filled actions per task group (toolbar, form footer, card action row); flag more than one solid primary, or resting solid danger outside approved contexts. Catalogue galleries are explicit exceptions | Runtime, on core Activity/Config/node-list fixtures |
| `DS-AES-SELECTION` | Elements with `aria-current`, `aria-selected` or `aria-pressed` do not use the solid primary-action fill unless excepted | Runtime |
| `DS-AES-DISABLED` | Rendered chroma of disabled controls at or below the neutral threshold once P-A3 is approved | Runtime, all button variants |
| `DS-AES-NESTING` | Count ancestors with a visible border between a page section and each control; warn above two | Runtime DOM walk on core fixtures |
| `DS-AES-LABEL` | Every visible `summary` or section header has non-empty visible text, not only an `aria-label` | Runtime |
| `DS-AES-RADIUS` | All elevated surfaces (computed shadow other than none, fixed/absolute overlays) share one radius value | Runtime computed style |
| `DS-AES-RAWCOLOR` | Core templates and stylesheets do not introduce raw colors or non-token utilities (`bg-white`, `bg-black/45`, hex) outside an allowlist | Source/template audit |

Each rule reports value, band, element, fixture, theme and source candidate in the same format as §4. Bands live in the development-only policy file, so tuning them is a reviewed change. Before an aesthetic change is approved, the audit should report current deviations as **known**; after approval, new deviations fail.

### Design review sheet

Add one static, deterministic fixture page, not a production page, that shows representative surfaces side by side in light and dark:

- page shell and toolbar with selected and unselected navigation;
- a dense administration section (parameters, an action card with arguments, a bindings row);
- a collection list, a status card set and a touch control group;
- all button variants at rest, hover, pressed, focused and disabled;
- a popover, a dialog and a toast.

Capture it in Chromium light/dark desktop and mobile as reviewed baselines. It gives reviewers one place to judge harmony and makes token changes visible in a single diff. Use stable built assets and existing no-build fixture patterns; do not add it to the Vite production inputs.

### Review checklist for baseline changes

Any approved screenshot change should be judged against a short checklist, recorded in the change description:

1. Is there at most one dominant action per task group, and does disabled content recede?
2. Do boundaries identify controls without dominating the surface?
3. Do light and dark show the same hierarchy and emphasis?
4. Are color uses semantic, with no new raw colors?
5. Is nesting shallow, and does every visible header have text?
6. Are radii, spacing and type roles from DESIGN.md?
7. Was the change also reviewed with a production system font (Segoe UI or SF Pro), not only the pinned DejaVu test font?

### Production-font review

CI intentionally pins DejaVu Sans for reproducibility. Because it renders wider and heavier than production system fonts, aesthetic decisions about weight, density and wrapping should also be checked periodically, and for any typography change, on Windows and macOS. Record these as manual review evidence; do not replace the pinned CI font.

## 6. Exception policy and rollout

Exception records should include `id`, `rule`, exact source/target scope, allowed property/value or condition, reason, owner, evidence, review date and removal condition. Permanent exceptions need a permanent rationale; temporary debt needs a review deadline. Report unused exceptions and fail malformed or overly broad records. Changes to exceptions and baselines require human review.

1. **Inventory/report-only:** validate rule mechanics on known pass/fail fixtures; record missing cases and candidate findings. Existing deviations must not silently become approved values.
2. **Protect existing invariants:** enforce current contract, token validity, density scope, stable assets and high-confidence accessibility regressions. Keep subjective hierarchy and proposed sizes informational until accepted.
3. **Approve/fix bounded differences:** field/button alignment, hit regions, contrast/focus/motion and token bypasses. Add focused regression assertions for each confirmed issue.
4. **Adopt incremental gates:** fail new unapproved violations; report remaining reviewed debt. Then promote agreed rules to whole-scope gates once coverage and exceptions are reviewed.

### Commands and delivery boundaries

Existing commands available now:

```sh
npm run test:visual-baselines
npm run test:browser:dist -- e2e/admin-control-density.spec.ts --workers=1
npm run test:browser:dist -- e2e/catalogue.accessibility.spec.ts --workers=1
```

Only the first was executed during this assessment. Browser commands require a prepared matching build and the supported environment; they produce test artifacts.

Possible future commands such as `npm run audit:design:source` and `npm run audit:design:browser` **do not exist yet**. If approved, source analysis should run without a build; browser analysis must consume an existing build and fail clearly when prerequisites/provenance are missing. Keep build preparation separate.

For later implementation, run focused unit/browser checks first. Coordinate one final gated build/full Vitest run on the integrated changes, then relevant full browser/release/asset-continuity checks on that exact output. Do not run repeated full builds merely to assess documentation. This assessment changes documentation only and does not require those application gates.

# Nodel WebUI v2 design-system assessment

**December closeout:** read the [consolidated findings and dispositions](design-audit/closeout.md) for executed tests and the four manual sessions. The source observations and aesthetic judgements below are the historical first pass; later operator evidence qualifies several of its proposals.

**Date:** 2026-11-29. **Disposition:** findings and proposals for review; no application implementation authorized or performed.

**Current audit baseline (addendum, 2026-12-03):** frozen source/build commit `4ae41074f1071a99ca84691f7438ff6377c675c2`, run `4ae4107-r1`; per-file `dist/` SHA256 inventory, pinned browser policy and actual preflight output are in ignored `build/design-audit/4ae4107-r1/provenance.json`. The first-pass assessment record below remains historical; the plan confirms relevant source, tests, config and canonical docs are unchanged between its `d703129` assessment base and this commit, so prior line references remain valid. This addendum is provenance only, not a new assessment or browser result.

- [Proposed DESIGN.md](../DESIGN.md): retained vocabulary, proposed approved values, semantic roles, component rules and exceptions.
- [Automated audit proposal](design-compliance-audit.md): existing test infrastructure, gaps, source/runtime rules and staged enforcement.

## 1. Executive assessment

Nodel already has a recognizable and substantially coherent design system. It does not need a replacement component library. Neutral surfaces, a blue accent, semantic status colors, named Tailwind aliases, shared primitives, native-font typography, explicit administration density and composition-first public controls form a sound foundation.

The main opportunity is **formalization and consistency at boundaries**: standalone semantic controls versus host-normalized controls; primary labels versus metadata; small auxiliary actions versus touch-first control shells; generic primitives versus specialized shadows; and explicitly enumerated accessibility rules versus actual focusable elements.

Fluent 2 is useful for role-based tokens, state distinction, restraint and native typography. Carbon is useful for productive density, aligned information and avoiding excessive visual framing in workbenches. Neither justifies replacing the neutral palette, adopting a framework, changing public component composition, copying table dimensions or reworking page navigation.

### Aesthetic verdict

The interface is **clean, calm and largely modern**, but it is not yet consistently refined. The neutral palette is pleasing in a restrained, professional way: pure-grey neutrals, white light-theme fields, a soft charcoal dark theme rather than pure black, flat surfaces and sparing blue emphasis. These choices align well with Fluent's approach and should be kept.

The interface looks less polished because of a small number of repeated visual decisions:

1. **Control outlines are clear, but heavier than necessary.** At about 4.7:1 in light mode and 5.2–6.5:1 in dark mode, they are 1.6–2.2 times the project's own 3:1 boundary requirement. Inside faint 1.5:1 card borders, every field and secondary button reads as a dark wireframe box. This is the main source of visual heaviness (A-01).
2. **Accent colors lack consistent restraint.** Dark-theme solid fills are noticeably more saturated than the muted surfaces, light-theme danger has roughly 1.8 times the chroma of the primary color, and light warning reads brown rather than amber (A-02).
3. **Emphasis can be inverted.** Disabled solid buttons become pastel or muddy colored blocks that attract more attention than available secondary actions. The selected navigation tab uses the same filled treatment as a primary action (A-03, A-04).
4. **Framing and section patterns vary.** Up to four nested bordered boxes, a blank disclosure bar, two different section-heading patterns on the same page and mismatched floating-surface radii all reduce perceived cleanliness (A-05 to A-08).

None of these require a redesign. Most can be addressed by **tuning existing tokens and treatments**, with measurable guardrails so the result stays consistent (A-10; [audit proposal §5A](design-compliance-audit.md#5a-aesthetic-consistency-guardrails)).

### Recommended decisions

1. **Retain** the palette structure, pure-grey neutrals, 5/6px surface radii, flat routine surfaces, named tokens, 36/44/56px size ladder and existing public APIs. **Tune**, subject to rendered review, control-boundary weight, dark-theme and warning fills, disabled solid treatment, selected-navigation emphasis and floating-surface radius (A-01 to A-04, A-08).
2. **Formalize** spacing/type roles, state requirements, surface ownership and bounded exceptions in DESIGN.md.
3. **Measure first** for small targets, opacity contrast, forced colors and reduced motion; source evidence is not a browser failure report.
4. **Approve separately** any changes to standalone fields, touch options, primary-label typography or token-bypassing special effects.
5. **Extend existing tests** with a report-only policy audit, then protect reviewed invariants and new regressions. Do not mass-update snapshots.
6. **Add aesthetic guardrails:** measurable target bands for boundary weight, fill chroma, emphasis, nesting and disabled neutrality, plus a reviewed design sheet and checklist for every baseline change.

## 2. Scope, evidence and limitations

The original assessment used the working tree based on commit `d703129de2dc8fb0126770a6787a9b4815116702`, canonical `docs/architecture.md` and `docs/web-components.md`, theme/Tailwind source, all eight production stylesheet modules, shared primitive definitions, component/template families, catalogue source, existing browser/unit tests and selected stored screenshots. The current review-session run is separately frozen at `4ae41074f1071a99ca84691f7438ff6377c675c2`; its exact build inventory and environment evidence are in the addendum above.

**Excluded:** experimental topology/Konva layouts and their implementation, fixtures, tests and existing user-owned changes. This assessment does not recommend or modify that work.

Graph evidence initially used project `home-nodel-source-nodel-webui-v2`, generation `2026-11-26T00:34:32Z`; final document/path checks used its auto-refreshed generation `2026-11-29T11:53:48Z`. The older `nodel-webui-v2` graph was not treated as current. Exact-path coverage checks were supplemented with source reads. The partial parse at `src/styles/40-core-administration.css:363,367` was checked directly and is ordinary log styling, not a product defect. PNG files are ignored by the code graph; graph coverage is not screenshot coverage. Source line references below are assessment-time anchors, not permanent IDs.

Classification:

- **E — existing convention:** visible in current source or documented as a contract.
- **M — measurable difference:** source values, selector coverage or calculated values differ. Assumptions are stated; not automatically a defect.
- **X — intentional exception:** a functional or documented reason supports keeping the difference.
- **P — proposed change:** not adopted and not implemented.
- **V — validation needed:** browser or human evidence is needed to decide severity or confirm behavior.

### Checks actually performed

- Read-only source/contract/test review and graph coverage checks.
- Visual inspection of twelve existing PNGs: Config light desktop and dark mobile; Activity light and dark desktop; node list light and dark; and catalogue theme-state review, faders/meters, button variants (light and dark), content surfaces and dark status variants. These are stored reference images, **not newly rendered evidence of current source**.
- `npm run test:visual-baselines`: passed its narrow retired-color scan (“No removed-theme colour candidates repeated 32 or more opaque pixels”). This is not browser execution or a comprehensive visual audit.
- Pure numerical WCAG relative-luminance and OKLCH lightness/chroma calculations for token values, opacity compositions and candidate refinements; see F-03 and §4A.

**Font caveat for aesthetic judgments:** stored baselines use the pinned test font (DejaVu Sans), which is wider and visually heavier than production system fonts such as Segoe UI or SF Pro. Heading weight, label density and wrapping judgments from baselines therefore overstate heaviness. Type aesthetics require a production-font review (A-10).

No application build, Vitest suite, Playwright browser run, screenshot refresh, real-device/high-contrast session or live Nodel operation was performed. No claims of complete runtime accessibility, visual-matrix coverage or current-release acceptance follow from this assessment.

## 3. Existing design language

| Area | Existing convention and evidence | Assessment |
| --- | --- | --- |
| Token organization | Channel colors plus full-color surface/control hooks; light root and dark override in `src/styles/00-tokens-base.css:6-160` | Strong semantic foundation; preserve the distinction between text and fill tokens |
| Tailwind | Named Nodel colors, four radius aliases, six shadow aliases, 13px type, four opacity roles and native/mono stacks in `tailwind.config.ts:8-64`; default spacing and breakpoints are extended, not replaced | Prefer these names over arbitrary repeated values; no custom framework needed |
| Shipped styling | Ordered imports in `src/styles.css:1-8`; stable CSS referenced by authored-page contracts | Keep semantic classes available independently of a page-specific Tailwind build |
| Surface hierarchy | Card/control/panel shadows `none`; floating popover/editor-status shadows in tokens `:55-64,138-143`; card/panel/popover/list rules in `30-semantic-surfaces.css:132-170` | Flat routine surfaces are deliberate, not missing elevation |
| Layout | Shell `max-w-7xl` and `px-4 sm:px-6 lg:px-8` in `10-semantic-foundation.css:4-6`; owned viewport/fill behavior `:26-117` | Preserve 80rem shell and 16/24/32px gutters; avoid replacing the layout model |
| Public buttons | Base native 44px, semantic compact 36px, standalone custom sm/md/lg 36/44/56px in `10-semantic-foundation.css:383-443`; compound contexts override some minima | Deliberate multiple contexts, not a universal 44px rule; minima are not guaranteed rendered heights |
| Administration density | Six explicit hosts, compact 36px/14px text and touch 56px/16px text in `40-core-administration.css:581-611` | Strong existing policy; do not “fix” unqualified Save buttons that already inherit it |
| Status and states | Rest/hover/active hooks, semantic fills/on-fill text, disabled/busy opacity, persistent active state in `10-semantic-foundation.css:410-628` | Preserve differences between selected, pressed, busy, disabled and read-only |
| Themes | Light opaque white fields, neutral light shell and charcoal dark surfaces; dark on-fill text deliberately dark | Existing contrast roles are more important than matching a reference palette |
| Contrast modes | Increased-contrast borders/focus and forced-color system roles in `90-accessibility.css`; background imagery suppressed in `25-backgrounds.css:46-57` | Substantial support exists; coverage must be checked per actual target |
| Editor | Shared syntax/cursor/selection tokens; 13px × 1.45 metrics in `50-editor-third-party.css:42-57` | Technical editing is an intentional productive-density exception |

### Shared semantic primitive inventory

Reviewed the complete documented primitive groups, not just buttons:

| Group | Classes / variants | Source and conclusion |
| --- | --- | --- |
| Actions | `.nodel-button`, primary/success/info/warning/danger, soft/outline/ghost/link, compact/touch treatments | `10-semantic-foundation.css:383-628`; state-rich and tokenized; typography differs by explicit size context |
| Fields and choice/navigation | `.nodel-field`, compact, `.nodel-link`, `.nodel-choice` | `30-semantic-surfaces.css:2-63,124-130`; standalone field-height difference and native-glyph target distinction need formal rules |
| Passive/floating surfaces | `.nodel-card`, `.nodel-panel`, `.nodel-popover` | `30-semantic-surfaces.css:132-151`; coherent flat versus floating policy |
| Collections | `.nodel-list`, `.nodel-list-item`, `.nodel-menu-item`, active item | `30-semantic-surfaces.css:157-306`; grouped list rows intentionally lose individual borders/radii; menu row density differs |
| Feedback | `.nodel-alert`, sm/md, danger and internally used warning styling; toast host/toast and tones | `30-semantic-surfaces.css:308-445`; preserve status semantics, assess dismissal targets and media-mode coverage |
| Heading and state hooks | `.nodel-section-heading`; supported `.is-disabled`, `.is-unreachable`, `.is-active`, `.is-busy` uses | Shared stylesheet/component-contract guidance; uppercase short headings and non-interchangeable state hooks are intentional |
| Related specialized surfaces | Collapse/description, group/status shells, confirmation/connectivity hosts, catalogue reference, editor overlays | Production stylesheet modules and family review below; these are not all public semantic exports |

The canonical component-contract styles list controls public availability. This inventory does not promote every internal selector, modifier or CSS variable into a supported authored-page API.

## 4. Findings and proposed treatment

### F-01 — standalone semantic fields and buttons do not share height (M/P)

**Evidence:** `.nodel-field` has 20px line-height, 8px vertical padding and 1px borders, with no minimum height (`30-semantic-surfaces.css:2-7`). Its compact modifier reduces vertical padding to 4px (`:33-35`). A normal single-line content box therefore yields nominal **38px**, or **30px compact**, at a 16px root. Equivalent buttons explicitly have **44px** or **36px** minima (`10-semantic-foundation.css:383-426`). Native browser affordances/content can alter an actual measurement.

**Boundary:** Eligible admin hosts override these metrics to 36/56px (`40-core-administration.css:598-611`). This is a standalone primitive issue, not evidence that core parameter/button rows currently mismatch.

**Proposal:** minimum 44/36px for standalone single-line fields, leaving textarea/native exceptions and host density intact. **Priority:** medium; visible but bounded. **Acceptance evidence:** side-by-side fields/buttons in ordinary and compact authored markup, light/dark, all engines, long labels and text enlargement. This is a proposed visual change.

### F-02 — touch-first shells coexist with smaller independent targets (M/V/P)

**Evidence:** select trigger 56px (`20-public-controls.css:275-280`), option buttons minimum 40px (`:391-393`); generic menu row nominal 38px (`30-semantic-surfaces.css:267-272`); toast close 28×28px (`:372-375`); description toggle 32×32px (`:797-804`); theme switch 64×32px (`:839-845`); fader nudges default 36×36px (`20-public-controls.css:1293-1301`).

The standalone custom-button ladder is not universal: fader-rail automatic-size buttons use a 36px minimum (`20-public-controls.css:1371-1373`), palette-grid buttons use 48px (`:723-725`), and select-panel buttons use the contextual 40px rule above. Palette custom picker/value fields use 44px geometry (`:759-779`). Contextual selector precedence, labels, content and layout can change actual rendered heights; these are existing compound-control conventions, not independent proof of a size defect.

These are different interaction roles, but their existence alone does not justify an exception to touch usability. Nor are these automatically WCAG AA failures: 24px minimum target rules, exceptions, neighboring targets and actual hit areas must be considered separately.

**Proposal:** retain visual track/glyph geometry, audit actual unclipped targets, and prefer at least 44px touch regions for secondary actions/options. Keep the standalone/base 56px primary and 36px compact button treatments, subject to the existing compound-context overrides above; an explicit size does not guarantee the base minimum wins in every context. **Priority:** high for measurement, medium for visual refinement. Do not add automatic pointer-based density switching.

### F-03 — enabled Copy affordance is faded below a candidate non-text contrast threshold (M/V)

**Evidence:** `.nodel-actsig-copy` combines `text-nodel-muted` with `opacity-faint` (`10-semantic-foundation.css:530-540`); Tailwind faint opacity is **0.6** (`tailwind.config.ts:47-51`) and light muted is RGB **82,82,82**. For an opaque white backdrop, source-over composition produces RGB **151.2,151.2,151.2**, with approximately **2.914:1** contrast. On page `#fafafa` the same calculation gives **2.863:1**. Hover/focus restores full opacity, which does not establish the resting affordance's contrast.

These are calculated solid-background candidates, not sampled pixels or a conformance finding. Inspect the actual icon, inherited backdrop, accessible text alternative and whether the glyph is needed to identify the enabled action. As calibration, raw light primary text/fill is about **5.934:1**, light danger text/fill **4.829:1**, and dark primary text/fill **6.469:1**; these selected passing pairs do not certify all states.

**Proposal:** if confirmed necessary information, remove decorative fading or choose a compliant semantic foreground. Do not weaken the shared muted color globally. **Priority:** high validation candidate.

### F-04 — forced-color focus coverage is not uniform across actual focus targets (M/V)

**Evidence:** fader nudges use `outline-none` and a box-shadow ring (`20-public-controls.css:1293-1323`). Forced-color generic surfaces include `.nodel-fader-nudge` and set `box-shadow: none !important` (`90-accessibility.css:79-110`), but the explicit forced-color focus outline list (`:127-145`) names the track, not the nudge. Toast close and description toggle also define shadow-ring focus (`30-semantic-surfaces.css:392-394,823-825`) without appearing in that explicit outline list. UA forced-color processing and inherited/native behavior need browser verification.

Ordinary `.nodel-menu-item` is absent from the generic forced-color surface list, although its active fill **and its focus outline** are explicitly handled (`90-accessibility.css:117,130`). Its increased-contrast focus is also present (`:34`). Missing generic surface membership is a coverage observation, not proof it renders incorrectly. Confirmation/connectivity dialogs similarly need behavior-based validation, not a mechanical requirement to appear in every selector list.

**Proposal:** tab through every actual target under forced colors; add system-color outlines where failures are confirmed. **Priority:** high; possible keyboard operability impact. Never report a menu focus gap that the source already covers.

### F-05 — reduced-motion intent may be overridden by component transition utilities (M/V)

**Evidence:** base-layer universal reduced-motion rules zero transitions (`00-tokens-base.css:275-281`); component-layer theme-switch/thumb and disclosure-icon rules apply `transition` or `transition-transform` (`30-semantic-surfaces.css:661-663,839-840,872-874`). Later/more-specific generated component rules can override the base-layer universal rule. Catalogue Copy has its own explicit reduced-motion handling (`10-semantic-foundation.css:311-314`).

The public toggle thumb also declares explicit 160ms transform/background/color transitions (`20-public-controls.css:67-70`) and belongs in the same computed-style audit; do not confuse it with the separate theme switch.

**Proposal:** inspect final computed transitions/animations under both preferences. Patch only confirmed nonessential motion leaks. **Priority:** high validation candidate. Playwright's default reduced-motion preference and screenshot `animations: 'disabled'` are not proof of CSS behavior.

### F-06 — font scale exists, but semantic type roles are not fully standardized (M/P)

**Evidence:** primary bindings labels are `text-xs` (12px; `src/components/nodel-bindings.ts:34-35,52`), while the activity filter context uses `text-sm` (14px; `src/components/nodel-log.ts:48-50`). Binding rows deliberately use 13/20 with 12px aliases (`nodel-bindings.ts:92-100`). Standalone/base semantic compact buttons use 12/20 while standalone/base custom `size="sm"` uses 14/20 (`10-semantic-foundation.css:425-435`); compound contexts can override those metrics, including palette-grid 12/16 type on explicitly sized children (F-02). Public text `xl` is 20/30, while ordinary Tailwind `text-xl` is 20/28 (`00-tokens-base.css:663-665`).

These are measurable role variations, not violations of a pre-existing universal ramp. The catalogue text scale and CodeMirror line height are deliberate exceptions.

**Proposal:** define role-based pairs; prefer 14px for primary admin field labels, retain 12px metadata and 13px technical content. Keep supported public size behavior unchanged. **Priority:** medium; approval required before changing labels.

### F-07 — specialized shadows bypass the otherwise coherent elevation contract (M/X/P)

**Evidence:** routine shadow tokens are `none`, floating shadows vary by theme (`00-tokens-base.css:55-60,138-143`). Fader thumb applies `shadow-nodel-panel` then replaces it with literal black 24% / white 50% inset shadows (`20-public-controls.css:1276-1281`). Theme-switch thumb uses `bg-white shadow-sm` (`30-semantic-surfaces.css:872-878`).

Tactile thumb contrast/elevation may justify this styling. The inconsistency is unformalized role ownership and theme override bypass, not a demand that every thumb be flat. A segmented control consuming a shadow token that resolves to `none` is **not** a defect.

**Proposal:** explicitly retain or tokenize the narrow tactile roles after light/dark/forced-color verification; do not reuse them for cards. **Priority:** low/medium.

### F-08 — backdrop and floating-surface hooks are not consumed consistently (M/P)

**Evidence:** generic popovers/toasts consume `--nodel-popover-background` and border hooks (`30-semantic-surfaces.css:146-150,345-349`); confirmation/connectivity dialogs use direct `bg-nodel-surfaceRaised` and `border-nodel-border` (`:459-463,555-559`). Their backdrops use `bg-black/45` (`:455-457,551-553`) despite a named backdrop color alias in `tailwind.config.ts:28`.

This does not prove a visible default-theme defect. It means an author/theme overriding the semantic floating-surface or backdrop role may get different results across hosts. Existing overlay blur/opacity can remain deliberate.

**Proposal:** decide which shared hooks should apply to all app-level floating surfaces, retaining existing names and defaults; make any visual differences explicit. **Priority:** medium token-governance issue, not a mandatory redesign.

### F-09 — nested administration frames can compete for hierarchy (E/P, visual judgment)

**Evidence:** bindings toolbar is a padded card (`nodel-bindings.ts:32`), sections are collapses (`:79`), and records are individual cards (`:92`). Stored Config screenshots show these nested borders in desktop and mobile. Similar schema nesting can be semantically useful.

This is a hierarchy judgment, **not a measured bug**. Carbon's restrained collection framing suggests reviewing whether each boundary communicates a different grouping. Do not convert the workbench to a new table or remove nested schema disclosures.

**Proposal:** document surface ownership; make only separately approved local border/padding adjustments where boundaries are redundant. **Priority:** low, optional polish. The existing mobile stack and record distinction take precedence. The aesthetic review quantifies this nesting and proposes a depth guideline (A-05).

### F-10 — specialized geometry must not be confused with spacing/radius drift (X)

**Evidence:** shared radii are 5/6/12px, while pad defaults use 0.45rem and directional corners 0.35–0.9rem (`20-public-controls.css:488-530`). Inline code uses 0.3125rem horizontal padding and 0.85em text; blockquotes use a 3px border (`30-semantic-surfaces.css:758-774`). Ring, track, swatch and native control geometry also depart from a rectangular-control scale.

**Conclusion:** preserve these as bounded geometric/content exceptions unless a demonstrated issue warrants change. Fluent itself permits optical spacing outside a strict 4px rhythm. **Priority:** documentation, not a remediation backlog.

### F-11 — markup variation inside density hosts is not evidence of size inconsistency (E/X)

Bindings often declares `.nodel-button-compact`; Parameters Save can use `.nodel-button`. The host rules normalize eligible controls either way (`40-core-administration.css:581-611`). Increasing Save to 44px merely to match its unqualified class would contradict the existing admin contract. Similarly, menu items are deliberately excluded from generic admin button normalization and CodeMirror is isolated.

**Conclusion:** inspect computed metrics before treating local class variation as a defect. Formalize the scope and audit it; do not require redundant attributes/classes on every child.

### F-12 — catalogue and no-build contracts are assets to preserve (E/X/P)

The catalogue follows stored/system theme, while its starter deliberately says `theme="dark"` (`components.html:7-25,85-86`; documented in `docs/web-components.md:26`). A copyable fixed-theme starter is not accidental theme drift. Memory-runtime attributes/wrappers and reference tables are catalogue infrastructure, not requirements for authored pages.

**Proposal:** use the existing catalogue as the state/variant review surface, explicitly label fixed-theme examples, and add missing audit fixtures without changing copied snippets or adding a page build. **Priority:** medium audit coverage; no starter rewrite required.

### F-13 — visual tests are substantial but not a design-policy inventory (E/M/P)

Existing Playwright coverage includes density, theme acceptance, catalogue accessibility/contrast, layout/fill, editor, modal focus, static authored pages and cross-browser sentinels. The retired-color baseline audit detects only six exact RGB colors, not spacing, typography, contrast or all theme drift.

**Proposal:** layer source policy and runtime assertions over existing tests; report explicit family/state/project coverage and unresolved cases. Use screenshot review for visual judgments rather than treating baseline equality as conformance. **Priority:** high foundation work, starting report-only. Detailed matrix and staged commands are in the [audit proposal](design-compliance-audit.md).

## 4A. Aesthetic findings

These findings answer whether the design is pleasing, clean, modern and consistent. They separate **measured facts** (token values, contrast ratios, OKLCH chroma) from **visual judgment**, which is labeled as such. All proposed values are starting points that require rendered light/dark/forced-color review and must keep existing accessibility checks passing. None are implemented.

### What already works well (E)

- **Neutral foundation:** light and dark neutrals are achromatic greys (OKLCH chroma 0), like Fluent's neutral ramp. They avoid the dated blue-grey cast of older slate-based themes, which the retired-color audit already guards against.
- **Comfortable dark theme:** `#e5e5e5` text on `#171717`/`#202020` charcoal avoids the glare of pure white on black while keeping strong readability.
- **Restrained emphasis:** the light primary blue (`#0369a1`, OKLCH L 0.50 / C 0.12) is calm and professional; accents are mostly used for state, not decoration.
- **Flat surfaces:** card, panel and control shadows are disabled; elevation is reserved for floating layers. This looks current and uncluttered.
- **Collections:** the node list is the cleanest pattern in the product, with one outer boundary, quiet 1px dividers, aligned identity/title/subtitle columns and a light trailing chevron. Light and dark versions are equally balanced. It should be the reference for list-like administration surfaces.
- **Card/divider hairlines:** 1.3–1.7:1 decorative borders are subtle and modern.

### A-01 — interactive outlines are clear but heavier than necessary (M, judgment)

| Boundary | Value | Measured contrast |
| --- | --- | --- |
| Light control border on white surface | `#737373` | **4.74:1** (4.09:1 on `#eeeeee`) |
| Light card / panel border / divider on white | `#d4d4d4` / `#c8c8c8` / `#e0e0e0` | 1.48 / 1.67 / 1.32:1 |
| Dark control border on control fill `#303030` | `#a3a3a3` | **5.23:1** (6.46:1 on `#202020`) |
| Dark card border / panel border on surface | `#454545` / `#555555` | 1.70 / 2.03:1 |

The existing catalogue test requires control boundaries to be **at least 3:1** (`e2e/catalogue.accessibility.spec.ts:315-423`). Current control borders exceed that by 1.6× in light mode and 1.7–2.2× in dark mode, while the container borders around them are very faint. Because the default `.nodel-button` is fully outlined, rows such as Refresh / New file / Upload / Edit or Select all / Clear selection read as dark boxed wireframes. In dark mode, light-grey outlines on status cards and default buttons are the most visually jarring element.

**Judgment:** the outlines are clear, which is important for usability, but their weight is somewhat dated and noisy. Fluent's secondary controls rely on lighter strokes, using a darker bottom stroke on inputs for identification.

**Proposal P-A1 (low risk):** keep the 3:1 policy and reduce control boundaries to the lower part of the band, measured on the *weakest* surface the control actually sits on, including subtle fills:

| Theme | Candidate | White / `#fafafa` | `#eeeeee` / `#e4e4e4` subtle | `#303030` / `#202020` / `#262626` |
| --- | --- | --- | --- | --- |
| Light | `#808080` | 3.95 / 3.78:1 | 3.40 / 3.11:1 | — |
| Dark | `#808080` | — | — | 3.34 / 4.13 / 3.83:1 |

Lighter values such as `#8a8a8a` (3.45:1 on white) fail on `#eeeeee` (2.98:1), so a light value around `#808080` is the practical floor while controls can sit on subtle surfaces. This reduces visual weight while preserving the current test.

**Decision D-1 (separate approval):** WCAG 1.4.11 does not require a visible boundary on a button already identified by its text label. Nodel's 3:1 boundary rule for *text buttons* is a project choice stricter than both WCAG and Fluent. Options are to keep it for all controls (current) or keep 3:1 for fields, toggles, steppers, pads and other boundary-defined controls while allowing text-labelled secondary buttons to use a lighter stroke plus subtle fill. This would amend an existing accessibility test contract and must not be done implicitly.

### A-02 — accent saturation is inconsistent across roles and themes (M, judgment)

OKLCH lightness / chroma of solid fills:

| Fill | Light | Dark |
| --- | --- | --- |
| Accent | 0.50 / 0.119 | 0.69 / 0.148 |
| Info | 0.51 / 0.086 | 0.70 / 0.123 |
| Success | 0.53 / 0.137 | 0.72 / **0.192** |
| Warning | 0.56 / 0.146 (hue 49°) | 0.77 / 0.165 |
| Danger | 0.58 / **0.215** | 0.64 / **0.208** |

- **Dark fills are bright and saturated** relative to near-black, zero-chroma surfaces. In the dark button gallery and dark Activity toolbar, Primary/Success/Danger read as neon blocks. The dark theme otherwise feels calmer than its fills.
- **Danger dominates:** light danger has about 1.8× the chroma of light primary, so a resting red button outweighs the primary action beside it (Recipe toolbar Save/Delete; bindings Save changes/Revert changes).
- **Light warning reads brown:** `#b45309` fill and `#92400e` text (hue ~49°, mid-low lightness) look rust-brown rather than amber, visibly so in the fader meter and Mute button. The dark fill was needed for white text; amber with dark text avoids that compromise.
- **Info and success** are close in hue (186° vs 150°) at similar lightness in light mode. They remain distinguishable with labels, but are a weak pair visually.

**Proposal P-A2 (requires rendered tuning):** cap solid-fill chroma near 0.12–0.15 in both themes and keep danger within about 1.4× accent chroma. A computed starting point, reducing chroma at the same OKLCH lightness and hue:

| Dark fill | Current | Candidate | Dark on-fill text contrast |
| --- | --- | --- | --- |
| Accent | `#0ea5e9` | `#44a4da` | 6.46:1 |
| Info | `#14b8a6` | keep (C 0.123) | 7.16:1 |
| Success | `#22c55e` | `#6bba7c` | 7.63:1 |
| Warning | `#f59e0b` | `#e4a658` | 8.45:1 |
| Danger | `#ef4444` | `#ca6c65` | 4.99:1 |

For light warning, consider an amber fill such as `#f59e0b` with dark `on-warning` text (8.35:1), matching the dark-theme pattern, instead of white on brown. These candidates can look dusty if over-applied; they define a direction and a measurable band, not final values.

### A-03 — disabled solid buttons invert emphasis (M, judgment)

Every variant uses `opacity: .55` when disabled (`10-semantic-foundation.css:420-422`). On solid fills this produces pastel or muddy colored blocks: light primary becomes about `#72aac9`, light danger about `#ea8585`, dark primary about `#12658b` and dark danger about `#8e3030`. In the Activity and Config baselines, disabled Save/Delete and Save changes/Revert changes are the most colorful elements in their rows, so unavailable actions attract more attention than available ones. Disabled controls are exempt from contrast requirements, so this is an aesthetic and hierarchy issue, not an accessibility failure.

**Proposal P-A3:** use one neutral disabled appearance for all variants: subtle background, muted text and decorative border, with no tone color. Keep `disabled`/`aria-disabled` semantics, the cursor and the existing `.is-disabled` hook. Fluent uses the same principle.

### A-04 — selected navigation uses the primary-action treatment (M, judgment)

The active toolbar tab is rendered as `nodel-button nodel-button-primary` (`src/components/nodel-toolbar.ts:472-477`). On Config, the filled blue tab competes with filled Save buttons; in dark mode the bright cyan tab is the loudest element on the page. Selection is a persistent state, not an action, and DESIGN.md already distinguishes the two.

**Proposal P-A4:** render the selected tab as a subtle selected state, such as the accent tint and text used by the active menu item, optionally with a 2px accent indicator. Keep `aria-current="page"`, keyboard behavior and the navigation structure.

### A-05 — nested frames and an unlabeled disclosure bar add visual noise (M, judgment)

- **Depth:** in Activity → Lifecycle, a select field sits inside four bordered boxes: section panel → action form card (`nodel-actsig.ts:44`) → arguments disclosure card (`schema-form.ts:59`) → field. Config bindings has a similar card → collapse → record-card stack (F-09). Each layer adds a border and padding, so content drifts inward and the page looks busier than its information requires. Compare the single-boundary node list.
- **Blank bar:** when an action has no argument label or description, the root-object disclosure summary renders only a chevron on a grey band (`schema-form.ts:60-66`). Its accessible name is “Arguments”, but there is no visible text. In both Activity baselines it reads as an empty or broken control.

**Proposal P-A5:** show the existing “Arguments” name visibly when no label is supplied. As a guideline, avoid more than two bordered surfaces between a page section and a control; prefer dividers, spacing or subtle fills for inner grouping. This keeps schema hierarchy and disclosure behavior while reducing noise. Changes beyond the visible label need separate approval.

### A-06 — two section patterns coexist on the same page (M, judgment)

Activity uses collapsible panels with internal headers for Console and Recipe, but plain 18px page headings outside any panel for “Actions & Signals” and “Log”. Config uses a collapsible panel for Parameters but a page heading plus separate card and panels for Bindings. Adjacent sections therefore have different header styles, positions and boundaries.

**Options for decision:** (a) document the distinction — collapsible panels for self-contained blocks, heading-plus-content for multi-part workbenches — and align heading spacing and type so the difference looks deliberate; or (b) give each page-level section the same collapsible-panel header. Option (a) is the minimal, non-structural choice; option (b) is a modest layout change requiring approval. No navigation change is implied.

### A-07 — uppercase table headings wrap and feel heavy in dense rows (M, judgment)

Bindings column headings use `.nodel-section-heading` (uppercase, tracked, bold). In a 5rem column, “SAVED STATUS” wraps onto two lines in the light Config baseline. Uppercase tracking is legitimate for short scanning labels, but sentence-case 12px semibold headings, as in Fluent and Carbon productive tables, read cleaner. Do **not** change the public `.nodel-section-heading` primitive globally; apply any change locally to the bindings header or prevent wrapping. The wider test font may exaggerate the wrap.

### A-08 — floating surfaces use two different radii (M)

Popovers and select panels use `rounded-popover` (12px; `20-public-controls.css:376`), while confirmation and connectivity dialogs use `rounded-panel` (6px; `30-semantic-surfaces.css:460,556`) and toasts use `rounded-card` (6px; `:346`). Floating layers that share elevation therefore have different shapes. Card (6px) and control (5px) radii are effectively one radius, which is fine.

**Proposal P-A8:** use one floating radius for all elevated surfaces. 8px would sit closer to the 6px card while staying visibly distinct; retaining 12px for all floating layers is the alternative. The existing token names remain.

### A-09 — minor interaction polish (judgment, low)

- Default button hover turns both the border and label accent blue (`10-semantic-foundation.css:410-411`), which makes secondary buttons look link-like on hover. A subtle background tint with an unchanged label is calmer and Fluent-aligned.
- Ghost buttons and inactive tabs carry a grey resting fill in light mode, so “ghost” is not visually transparent. This is acceptable if documented as the ghost appearance.
- Closed disclosures in equal-height grid rows show the grey header above an empty stretched body in the catalogue state-review example. This is likely a fixture layout effect; verify before acting.

### A-10 — consistency mechanisms exist but guard minimums, not aesthetics (M/P)

Existing mechanisms include named tokens, semantic classes, AGENTS.md styling rules, the 3:1 boundary and contrast tests, curated screenshot baselines and the retired-color audit. They prevent *too little* contrast and accidental drift from approved screenshots. However:

- No check bounds **excess** emphasis, so outlines, saturation or filled emphasis could become heavier without any failure.
- Baselines freeze the current look, including A-01 to A-08. Updating one requires approval, but there is no aesthetic rubric for judging the change.
- There is no theme-parity check: light and dark fills can diverge in perceived weight unnoticed.
- Templates can introduce raw colors such as `bg-white` or `bg-black/45` without a lint check.
- All visual review uses one Linux test font, not production fonts.

**Proposal P-A10:** add measurable aesthetic guardrails with target bands, a design review sheet and a short review checklist, initially report-only. See [audit proposal §5A](design-compliance-audit.md#5a-aesthetic-consistency-guardrails) and [DESIGN.md §3.3](../DESIGN.md#33-aesthetic-principles-and-target-bands).

## 5. Component-family assessment coverage

The following is a source/design review inventory, not a claim that every component/state was rendered in this assessment. Component names identify the corresponding files under `src/components/`; supporting shared CSS and contract definitions were also reviewed.

| Family | Reviewed components / surfaces | Conclusion |
| --- | --- | --- |
| Shell/navigation | App, toolbar, page, footer, link, node-menu | Preserve neutral header, responsive navigation and safe-area/fixed-footer rules; menu sizing/focus belongs in the audit |
| Composition | Row, column, control-grid, group, control-space, template | Existing hierarchy and equal-cell/fill model are intentional; no replacement architecture |
| Disclosures/theme | Collapse, description, theme-toggle | Owner-controlled open surfaces coherent; small independent targets and motion/focus coverage need measurement |
| Direct controls | Button, toggle, segmented, select | Shared roles/states coherent; preserve size/tone/variant API; distinguish trigger and option policies |
| Adjustment controls | Stepper, pad, fader | Specialized geometry justified; hit regions and tactile shadow roles need explicit treatment |
| Values/status | Text, title, clock, readout, meter, status, status-indicator | Keep type/range/zone semantics; do not make read-only displays look actionable |
| Color selection | Palette | Preset/custom swatches are authored values rather than theme tokens; preserve accessible/visible-label rules, optional native picker, readonly/editable/hidden value feedback, select/live/commit phases and no-build child-button composition; separately validate non-color selection cues and targets |
| Media/content | Image, icon, QR, Markdown, host-icon | Content-driven colors/geometries and QR black/white are legitimate; maintain accessibility and authored-background caveats |
| Nonvisual behavior | Shortcut and structural helpers | Do not add layout or visual chrome; preserve behavior contract |
| Discovery/admin entry | Node-list, add-node, node-menu | Keep collection boundaries, local/network distinction and host identity; use shared fields and popovers |
| Operation | Console, log, host-log, actsig | Dense technical typography appropriate; Copy-opacity candidate and focus/state checks prioritized |
| Configuration | Params/schema forms, bindings | Host density already systematic; label hierarchy and nested framing need explicit design roles, not page redesign |
| Authoring | Editor, toolkit editor/reference | CodeMirror metrics and token-based syntax are intentional exceptions; preserve draft/reload/import feedback and control boundary |
| Diagnostics | Diagnostics and diagnostic charts | Dense numbers and chart series need content-specific rules, not generic surface normalization |
| App-level feedback | Toast, confirmation, connectivity | Existing lifecycle/focus policy preserved; audit all dismiss/actions under forced colors and constrained viewports |
| Catalogue | Component demos, generated reference, quickstart/code copy, themes/backgrounds | Reuse as audit surface; keep snippets no-build and memory demonstrations non-production |

## 6. Stored visual observations

The six inspected baselines support the current direction rather than a redesign:

- Config light desktop uses legible white fields, restrained boundaries and aligned administration rows. Bindings' smaller labels and nested record borders are visibly different from Parameters, consistent with F-06/F-09.
- Config dark mobile retains stacked records and distinct field fills; the long page is a consequence of existing workbench composition, not grounds for introducing a new responsive architecture.
- Activity dark desktop shows distinct console/editor technical content, clear section grouping and sparse blue primary emphasis. Multiple justified nested surfaces must be evaluated by function.
- The catalogue state-review image distinguishes open/closed ownership and enabled/read-only/disabled fields. The fader image demonstrates why track/thumb geometry should not be forced into rectangular button rules.
- The button-variant gallery is deliberately more colorful than a production task group; it is an exception to “one dominant primary action,” not proof of excessive production color usage.
- The additional aesthetic-review images (Activity light, node list light/dark, dark button gallery, dark status variants and light content surfaces) support §4A: the node list and content surfaces look clean and modern; dark solid fills and dark control outlines look loud; disabled solid buttons and the unlabeled arguments bar are visible in both Activity themes.

No pixel counts, current layout failures or current contrast pass/fail decisions were inferred from these historical images.

## 7. Proposed review/implementation order

| Stage | Decision / output | Must remain unchanged |
| --- | --- | --- |
| 1 — specification review | Accept/amend values, role vocabulary and exceptions in DESIGN.md | Application behavior, public contract and pages |
| 2 — report-only audit | Source AST + runtime role/state inventory and exception register | Production assets and authored-page build model |
| 3 — confirmed accessibility issues | Verify/fix F-03/F-04/F-05 and actual target failures; focused regressions | Native semantics, focus ownership and action contracts |
| 4 — approved visual refinement | F-01/F-02/F-06/F-07/F-08, each separately scoped | Density boundaries, component attributes and navigation |
| 4A — aesthetic tuning | P-A1 boundary weight, P-A3 neutral disabled, P-A4 selected navigation and P-A5 visible arguments label; then P-A2 fills and P-A8 floating radius after rendered side-by-side review; decide D-1 and A-06 | 3:1 boundary and 4.5:1 text checks, public tone/variant APIs, navigation structure |
| 5 — optional polish | Review nested framing only where redundant; A-07/A-09 | Schema/workbench composition and mobile behavior |

The approval points are explicit: field minimums, secondary touch targets, primary-label type, tactile elevation, overlay-token ownership and each aesthetic proposal (P-A1 to P-A8, D-1, A-06). Token value changes should land as one coordinated, reviewed baseline update rather than piecemeal snapshot refreshes. Nothing here proposes automatic mass normalization, adding Fluent/Carbon packages, changing a public component API or including topology.

## 8. Reference interpretation

The official reference links and consultation date are in [DESIGN.md §12](../DESIGN.md#12-reference-basis). In particular:

- Fluent's global/alias-token distinction supports Nodel's semantic customization, not renaming its public CSS API.
- Fluent's 4px-oriented spacing with optical half-steps supports a consistent rhythm without banning existing 6/10px gaps.
- Fluent's elevation and button guidance support restrained emphasis; Nodel's flat passive surfaces remain appropriate.
- Carbon's productive typography and aligned dense tables inform administration rules, but its 24/32/40/48/64px table choices are not Nodel's control-density contract.
- WCAG target-size and focus guidance provide testable accessibility constraints; matching a reference design language does not establish conformance.

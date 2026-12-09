# Design audit closeout · 8 December 2026

**Decision:** retain Nodel’s components, public attributes, semantic classes, no-build assets and density contracts. Refine **what gets emphasis**: the operator found outlines useful on buttons but distracting on successive passive containers. All four solo sessions returned; this is a completed review, **not a compliance certification or an implementation approval**. Experimental topology is excluded.

## Evidence index and scope

| Evidence | What it establishes |
| --- | --- |
| [Coverage register](coverage-register.md) and [run log](run-log.md) | Frozen `4ae4107-r1`, 160 asset hashes matched. Existing browser suite: 1,147 passed, 568 expected skips. Separate report-only matrix: 50 passed in 10 projects, not 50 policy passes. Of 6,206 records, 5,477 were candidates, 599 unverified and 130 synthetic exceptions. Source analysis produced 1,468 records, not 1,468 defects. |
| [S1: desktop workflows](sessions/S1/README.md) | What drew attention, how saved values and binding states were recognized, and how a reload affected the operator’s place. |
| [S2: narrow screens and touch](sessions/S2/README.md) | 360×800 desktop emulation plus mobile observations; small-screen grouping, return-to-top navigation and feedback. An emulated tap is not a physical target-size measurement. |
| [S3: keyboard and accessibility](sessions/S3/README.md) | Windows Chrome, Narrator, ordinary dark theme, Windows contrast theme and 200% browser zoom on specific tasks. No assistive-technology finding is generalized to every platform. |
| [S4: decisions](sessions/S4/decisions.md) | Six single-variable visual comparisons, one reviewer. Mockups establish preference, not production behavior, measured contrast, safe-area handling or approval to update baselines. |

The register has 326 cases: 23 verified against retained exact-slice evidence, 176 mapped to assertions (“covered”, not individually reconciled to execution), 125 missing, one excepted and one not applicable. Do not add the manual observations to those counts as though they were automated passes. Outstanding verification makes the compliance conclusion provisional.

## Prioritized follow-up

Owner labels below denote the proposed implementation or verification role, not assigned staff. Preserve existing focus, contrast, native semantics and saved data through every change.

| Priority / owner | Observed consequence | Disposition and acceptance check |
| --- | --- | --- |
| First · accessibility + controls | Selected palette preset remained operable with Space but lost its visible keyboard outline in ordinary dark mode, including at 200% zoom. Both presets showed focus in Windows contrast mode. | Reproduce keyboard selection, Tab and Shift+Tab on each preset; capture actual focus target and settled indicator. Selection and keyboard focus must remain distinguishable together. Retest Windows contrast mode. |
| First · accessibility + feedback | Narrator announced the notice trigger or dismiss button, not the notice contents in the tested workflow. The visible Workbench validation error was not announced on submit; part of the correction was read only after direct interaction. | Test each path separately with Windows Chrome/Narrator. Inspect accessible text, live-region timing and input/error association. Verify a useful notice or correction is spoken **when needed**, without moving focus to a traceback or causing repeated announcements. Keep diagnostic detail available separately from a concise operator message. |
| First · controls + feedback | After Enter on Call or dismissing a notice, no outline was apparent. Next Tab from Call reached the field; Shift+Tab after dismissal reached the trigger. | Instrument actual focused element before/after rerender or dismissal. Preserve a visible, predictable keyboard position, then test subsequent Tab order. Do not diagnose DOM focus loss from a missing outline alone. |
| Verify · accessibility | The theme thumb seemed to slide during the reduced-motion check. | Verify `prefers-reduced-motion` matches in the browser; compare computed and observable motion against no preference. No proven motion-policy failure yet. |
| Next · administration | Saving a parameter worked but a reload collapsed Parameters and hid the value; a possibly green “saved” notice was fleeting. Revert and Reset worked, but mobile confirmation required scrolling back to the changed content. | Preserve section/open state and useful position across a required reload. Check concise completion feedback at the action site, also accessible without sight. Do not suppress a necessary reload or treat a press animation as confirmation. |
| Next · administration + shell | Stacked binding values were readable but row boundaries were hard to scan; reaching mobile navigation required scrolling back up. | Apply the text-plus-tint and compact sticky-bar candidates on a workbench fixture. Check draft vs selected vs focused rows; verify anchored navigation in both orientations without clipped focus, obscured headings or duplicated safe-area space. |
| Next · design + administration | Nested Parameters frames competed with editable fields; disabled Save/Delete in light mode could be clearer. | Remove one passive inner stroke, not the input stroke. Test neutral disabled styling where no enabled counterpart is adjacent. Retain label legibility, disabled semantics and current density. |
| Optional · theme + public controls | Near-black made content stand apart; either fader frame conveyed grouping. | Compare `#090909` canvas on real populated dark screens, retaining fills/text; audit rest/hover/focus and overrides before adoption. Quieter enclosing fader frame is optional: preserve track, thumb, focus and button boundaries. |

**Retain:** grouped list navigation remained easy to scan; text on the Changed badge was useful; select Escape returned to the dropdown without committing; fader and stepper stayed in sync; the native colour picker appropriately differed by platform. A successful single tap or a three-option landscape menu is not evidence for all target sizes or long menus.

**Defer:** do not globally lighten every border, mute all dark accents, rework the selected tab, unify every floating radius, or enforce aesthetic numeric ceilings because first-pass analysis suggested them. The prominent Activity tab was noticed, not identified as a problem. The reviewer did not mind vivid dark fills. Standalone field alignment, candidate icon contrast, specialized geometry, focus/media coverage beyond the tested paths and other first-pass findings remain scoped follow-ups in the [assessment](../design-assessment.md); none is automatically resolved by this review.

## Handoff and guardrails

### First-pass decision index

| Finding IDs | Disposition, rationale and next responsible role |
| --- | --- |
| F-01, F-02 | Verify standalone alignment and actual hit regions before resizing; controls owner tests compound contexts and 36/44/56px boundaries. |
| F-03, F-04, F-05 | Accessibility owner measures enabled Copy contrast, forced-colour focus on auxiliary controls and computed motion under both preferences; do not extrapolate the palette result to every control. |
| F-06, A-07 | Defer type-role changes; administration owner checks long/wrapping labels with production fonts first. |
| F-07, F-08, A-08 | Defer shadow/radius/overlay token convergence until the theme owner compares real floating and tactile surfaces, including overrides. |
| F-09, A-05 | Recommend scoped frame reduction from S4. Separately, schema-form owner should test visible fallback “Arguments” on an unlabeled disclosure, preserving accessible naming. |
| F-10, F-11, F-12 | Retain functional geometry, host-specific density and catalogue/no-build exceptions; component owners protect these in regression tests. |
| F-13, A-10 | Tooling owner retains report-only checks and prioritizes missing high-impact state cases; do not auto-promote candidate records to violations. |
| A-01, D-1 | Retain existing boundary minimum and button affordances. Accessibility owner may compare quieter passive frames, not relax the 3:1 project test. No change to the test policy is approved. |
| A-02 | Theme owner prototypes canvas only; defer warning-hue and global chroma changes because neither was selected in the returned comparisons. |
| A-03, A-04 | Recommend the light disabled treatment; defer a change to active-tab styling. Shell owner validates disabled legibility and current-page identification separately. |
| A-06, A-09 | Defer uniform section headers, hover/ghost changes and fixture stretch refinements. Administration/design owners first verify the problem on actual routes; do not restructure pages. |

### Session coverage limits

- **S1:** desktop node/Workbench/Touch Panel tasks returned; exact font/environment, full diagnostics/editor/status/overlay contact-sheet review and final Workbench preview reset not verified.
- **S2:** emulated portrait and mobile checks returned; full compact-versus-touch Bindings comparison, safe-area dimensions and nested live authored-page URL not verified.
- **S3:** actual Windows Chrome/Narrator, palette, notice, action and zoom observations returned; Copy/dialog focus paths, text-only enlargement, macOS and exact 320 CSS-pixel manual reflow not verified.
- **S4:** static alternatives substituted for injected real-page comparisons. No per-session served CSS hash or rendered 3:1 boundary / 4.5:1 text acceptance evidence retained for the candidate pairs. Validate before production adoption.

1. Reproduce the first three rows on the unchanged build before designing fixes. Preserve cases for selected+focused, dynamically removed controls and announcement timing; automated computed styles or axe alone do not validate speech or perception.
2. For approved design prototypes, compare the same populated screens, state and data in both themes and densities. Keep source/token and Playwright aesthetic checks report-only. Protect existing accessibility minima; no baseline refresh until a reviewer accepts the exact rendered change.
3. Keep the new work development-only. Do not change custom element contracts, authored-page build requirements or production assets as part of closeout. Any later product change needs focused tests and release/no-build checks.
4. No additional manual session is required to deliver these findings. Broader coverage (including macOS/VoiceOver, long real binding lists, more colour combinations, actual production prototypes and full reflow/motion coverage) remains unverified. Use targeted retests after implementation, not another round of every card.

**Operational boundary:** The operator waived the pre-deploy UI backup. Do not promise rollback from a nonexistent backup. No node deletion, restore, redeploy, parameter write or binding write is part of this report. S1 records restoration of the room label; S2 records revert feedback and panel reset values Welcome/40. These are observations, not proof that all runtime state was restored after S3. Retain audit nodes unless cleanup is separately authorized.

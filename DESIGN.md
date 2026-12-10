# Nodel WebUI v2 design specification — proposed

**Status: partially implemented recommendations; the broader proposed design policy remains unadopted. Assessment date: 2026-11-29. Current frozen audit baseline: `4ae41074f1071a99ca84691f7438ff6377c675c2` (run `4ae4107-r1`; see [coverage register](docs/design-audit/coverage-register.md) and ignored provenance at `build/design-audit/4ae4107-r1/provenance.json`). Implementation outcomes and evidence are recorded in [the implementation register](docs/design-audit/implementation.md).**

This document proposes a design vocabulary for the existing UI. The focused changes recorded in the implementation register are implemented production behavior; they do not adopt this document's entire proposed policy, authorize unrelated implementation, change the public component contract, or supersede [architecture guidance](docs/architecture.md) and [component guidance](docs/web-components.md). “Must” and “approved” below describe the proposed specification **if accepted**. Existing differences are not retrospectively classified as implementation defects.

### Implemented refinements (scoped adoption) · 9 December 2026

The following specific outcomes are implemented and covered by focused tests; this is not adoption of every proposed value or a compliance claim:

- Preserve visible keyboard focus through selected/active states, broaden forced-colour focus handling, suppress nonessential reduced motion, and keep enabled Actions/Signals Copy at full opacity.
- Preserve keyboard position through busy/completion transitions; provide persistent announcements and concise action errors with separately available technical detail; preserve Parameters workbench state through verified refresh.
- Reduce only the approved nested Parameters/Arguments passive frames, show the visible “Arguments” fallback, and tint changed Bindings rows while retaining the Changed text badge.
- Keep the core `nodel.html` toolbar sticky only at narrow or short-landscape sizes. Authored toolbars and `nodes.html` remain static.
- Set dark document-body canvas to `#090909`, leaving `--nodel-bg` (including explicit app/theme background resets) and inset surfaces unchanged. Neutralize disabled solid actions in light mode only; preserve dark and non-solid variants. Adopt the scoped field minimums and verified larger independent hit regions while retaining the admin 36/56px and compound-control sizing contracts.
- Keep the fader perimeter unchanged; examples may opt out of the surrounding group surface with `surface="none"`.

All other candidate bands and aesthetic changes below remain proposals unless the implementation register says retained. Manual assistive-technology speech, physical-device touch, full-suite/release gates, and the final integrated closeout remain unverified/pending; see [residual limits](docs/design-audit/implementation.md#residual-limits-and-closeout-boundary).

Read alongside the [assessment and evidence](docs/design-assessment.md) and [automated audit proposal](docs/design-compliance-audit.md). The original assessment evidence remains dated 2026-11-29 and references its first-pass source revision; this audit's current frozen build/source identity is recorded separately above and in provenance. Experimental topology/Konva layouts, their styles, fixtures and tests are excluded from all three documents.

## Post-review recommendations · 8 December 2026

The [audit closeout](docs/design-audit/closeout.md) and [six comparison decisions](docs/design-audit/sessions/S4/decisions.md) qualify the first-pass candidates below. The specific scoped implementations are listed in the [implementation register](docs/design-audit/implementation.md); the remaining proposals here are not adopted policy, and the numeric bands remain report-only hypotheses.

- **Passive versus interactive boundaries:** the targeted redundant inner Parameters/Arguments frames are removed; actionable field and button boundaries remain. No fader-owned stroke was changed; optional `surface="none"` changes only the enclosing group.
- **Mobile workbenches:** the core `nodel.html` toolbar is sticky at the implemented narrow/short-landscape breakpoints; authored toolbars and `nodes.html` remain static. The Changed text badge remains alongside the scoped changed-row tint. Safe areas and focus/anchor clearance are tested.
- **Theme and disabled roles:** dark document-body canvas is now `#090909`; the dark `--nodel-bg` theme token remains `#171717` for app-owned `background-color="theme"` resets and inset surfaces, preserving explicit app/ancestor overrides. The frozen baseline's body canvas was historically `#171717`. Light disabled solid actions use a neutral treatment; dark and non-solid variants are unchanged. Accent desaturation is not adopted.
- **Feedback and continuity:** implemented focus continuity through tested action/reload paths, persistent DOM announcements, concise corrective text with optional diagnostic detail, and reduced-motion cascade handling. Manual AT speech and broader paths remain unverified.
- **Scope:** existing §3.3 aesthetic thresholds remain report-only hypotheses; no blanket border, chroma, selection or radius migration, or public API change follows from the six preferences. The 30 screenshot baselines updated for the implemented visual changes are listed in the separate Unit G evidence; no general baseline refresh is approved.

## 1. Direction and compatibility

Nodel is a neutral, legible equipment-control and administration UI. Microsoft Fluent 2 is the primary reference for semantic tokens, visual hierarchy, interaction states, native typography and accessibility. IBM Carbon is a secondary reference for dense workbenches, aligned fields, restrained productive typography and progressive disclosure. Neither is an implementation dependency or a pixel-for-pixel target.

Retain:

- Custom elements, Tailwind, JsViews schema forms, CodeMirror and the existing page structure. Do not introduce a component framework, replacement grid or new navigation model.
- The neutral light/charcoal palette, blue accent, flat passive surfaces and existing 5/6/12px radius vocabulary. Adopting Fluent's 4/8/12px radii is **not** proposed. Targeted tuning of individual values within this palette (control-border weight, fill saturation, warning hue, one floating radius) is proposed in §3.3 and §7 for review; it is refinement, not replacement.
- Separate administration and authored-control density contracts. Do not adopt Carbon's table row sizes as a new Nodel sizing API.
- Composition-first authoring: groups own visible labels and passive surfaces; controls own interaction; status blocks own stateful surfaces. Accessibility-only `label` fallbacks must not become unexpected visible headings.
- Existing attributes, values, defaults, action phases, signal targets, events, eager/lazy registration and `fill` ownership. No density attribute or automatic pointer-based density switch is proposed.
- Plain, no-build authored HTML using stable `v2/nodel-webui.js` and `v2/nodel-webui.css`, with the complete matching `v2/` directory. A new authored page must not require a Tailwind scan or compilation.
- Native semantics, keyboard behavior, focus restoration, error announcements, confirmation behavior, offline presentation and reduced-motion/high-contrast support.

### Status notation

| Mark | Meaning |
| --- | --- |
| **E** | Existing source/documented convention, proposed for retention |
| **I** | Scoped implementation verified by focused evidence; not blanket adoption of this draft |
| **M** | Measurable source difference; see assessment for assumptions and severity |
| **X** | Intentional, bounded exception with a reason |
| **P** | Proposed rule or visual refinement; approval and verification still required |

All dimensions below are CSS pixels at the default 16px root size, unless stated otherwise. Prefer `rem` for scalable typography/spacing/control minima; use pixels for hairline strokes and existing pixel radius tokens. Do not set the root font size merely to enforce these measurements. Minimum heights are not clipping heights.

## 2. Ownership and implementation layers

**E:** `src/styles.css` imports, in order, tokens/base, semantic foundation, public controls, backgrounds, semantic surfaces, core administration, editor/third-party styling and accessibility overrides. Retain that separation.

1. **Values and roles:** existing `--nodel-*` theme properties in `00-tokens-base.css`.
2. **Utility aliases:** named colors, radii, shadows and type extensions in `tailwind.config.ts`.
3. **Stable semantic primitives:** shipped `.nodel-*` classes and documented component styling properties.
4. **Local composition:** Tailwind utilities for layout and simple styling; raw CSS for geometry, generated Markdown, editor integration, runtime selectors and custom-element defaults.

For repository templates, the existing build discovers Tailwind usage. For independently authored no-build HTML, arbitrary new utilities are **not guaranteed to be present** in the distributed stylesheet. Prefer documented components and shipped semantic classes, and use only utilities known to ship; never require a page-specific Tailwind build to realize a specification example.

**P:** Express the approved values and exceptions in a development-only audit manifest after review. It must not become a runtime dependency or a second component API. Semantic class exports remain curated by `src/component-contract/`; internal classes must not become public merely because the audit observes them.

RGB-channel properties (for example `--nodel-accent: 7 89 133`) are consumed as `rgb(var(--nodel-accent))`; complete-color properties (for example `--nodel-control-border`) are consumed directly. Preserve formats, supported overrides and fallback semantics. Do not convert all tokens to hex or export every internal custom property.

## 3. Color and surface roles

### 3.1 Proposed approved palette: retain current values (E)

Hex is used here for readability; the channel-token implementation remains unchanged.

| Token suffix after `--nodel-` | Light | Dark | Semantic role |
| --- | --- | --- | --- |
| `bg` | `#fafafa` | `#171717` | Theme background token; dark document body canvas is separately `#090909` |
| `fg` | `#171717` | `#e5e5e5` | Primary readable content |
| `surface` | `#ffffff` | `#202020` | Card/content surface |
| `surface-raised` | `#ffffff` | `#262626` | Panel/floating surface; not a requirement for a shadow |
| `muted` | `#525252` | `#b0b0b0` | Secondary text, not disabled text |
| `border` | `#d4d4d4` | `#454545` | Decorative separators, not every interactive boundary |
| `accent` | `#075985` | `#38bdf8` | Links, accent text and state detail |
| `accent-fill` | `#0369a1` | `#0ea5e9` | Primary-action/selected fill |
| `info` / `info-fill` | `#0f766e` / `#0f766e` | `#5eead4` / `#14b8a6` | Informational control/status tone |
| `success` / `success-fill` | `#15803d` / `#15803d` | `#4ade80` / `#22c55e` | Positive/completed/healthy state |
| `warning` / `warning-fill` | `#92400e` / `#b45309` | `#fbbf24` / `#f59e0b` | Caution/attention |
| `danger` / `danger-fill` | `#b91c1c` / `#dc2626` | `#f87171` / `#ef4444` | Destructive action/error |
| `on-accent`, `on-info`, `on-success`, `on-warning`, `on-danger` | `#ffffff` | `#171717` | Text on the corresponding solid fill |
| `danger-bg` / `danger-border` | `#fef2f2` / `#f87171` | `#450a0a` / `#991b1b` | Error surfaces and borders |
| `focus` | `#0369a1` | `#7dd3fc` | Keyboard focus |
| `backdrop` | `#171717` | Inherited `#171717` | Existing backdrop channel token |
| `status-off` | `#171717` | `#a3a3a3` | Inactive status mark |
| `status-track-background` / `status-track-border` | `#e5e5e5` / `#737373` | `#333333` / `#a3a3a3` | Meter/status tracks |

The table describes theme-token values, not every painted background. The historical `4ae4107-r1` dark body canvas was `#171717`; the implemented dark `--nodel-body-background` is now `#090909`. `--nodel-bg` remains `23 23 23` (`#171717` dark), including for explicit app-owned `background-color="theme"` reset compatibility and inset surfaces. The body-canvas change does not retarget that app backdrop or inherited/app-level `--nodel-bg` overrides.

| Complete-color role | Light | Dark |
| --- | --- | --- |
| Document body / card / panel / popover backgrounds | `--nodel-body-background` (`#fafafa`) / `surface` / `surface-raised` / `surface-raised` | `--nodel-body-background` (`#090909`) / `surface` / `surface-raised` / `surface-raised` |
| Toolbar background / border | `#f0f0f0` / `#d4d4d4` | `surface` / `#454545` |
| Control resting background / border | `surface` / `#737373` | `#303030` / `#a3a3a3` |
| Control hover background / border | Accent at 7% / 72% alpha | Accent at 10% / 62% alpha |
| Control active background / border | Accent at 12% / 88% alpha | Accent at 16% / 78% alpha |
| Subtle background / hover | `#eeeeee` / `#e4e4e4` | `#303030` / `#383838` |
| Card border / panel border / divider | `#d4d4d4` / `#c8c8c8` / `#e0e0e0` | `#454545` / `#555555` / `#454545` |

These values are a retained baseline, **not certification that every alpha, filter or opacity combination passes contrast**. A foreground token must be tested on its actual composited surface in every interactive state. §3.3 proposes tuning a small number of these values (control borders, dark and warning fills); until approved, the values above remain the baseline.

### 3.2 Application rules

- **E:** Ordinary surfaces are opaque, neutral and flat. Enabled light fields remain white. Do not use disabled opacity to de-emphasize enabled fields.
- **E:** Use `accent` for text and `accent-fill` with `on-accent` for solid actions; analogous rules apply to other semantic colors. Never assume white text on dark-theme fills.
- **P:** Use one dominant primary action within a task group, not necessarily one per page. A catalogue variant gallery is an explicit exception. Preserve destructive intent and confirmations; do not turn Revert/Delete into primary actions for visual symmetry.
- **E/P:** Status includes a label, icon, shape, position or other non-color indication. Selected, pressed, busy, disabled, read-only, unavailable and error are different states.
- **E:** Soft/outline controls, error notices, selection, backdrops and data visualizations may use alpha. Do not ban alpha globally; constrain it by role and test the actual background.
- **P:** Active operational glyphs must not lose necessary contrast through decorative opacity. Disabled contrast exemptions must not be applied to enabled Copy, Retry or disclosure controls.
- **X:** Authored backgrounds and palette/image/icon content can supply non-theme colors. This is content/authoring capability, not permission for arbitrary colors in core templates. Authors remain responsible for their background combinations.

### 3.3 Aesthetic principles and target bands

**P:** Nodel should look **calm, clean and modern**: quiet neutral structure, clear but light boundaries, color reserved for meaning, one level of emphasis per task group and consistent shapes. The rules below turn those qualities into measurable bands so consistency can be checked rather than argued. Bands are initial proposals, tuned after rendered review; see the [assessment §4A](docs/design-assessment.md#4a-aesthetic-findings) for evidence.

| Principle | Measurable target band (proposed) | Current state |
| --- | --- | --- |
| Boundaries identify, not dominate | Interactive control boundaries **3.0–3.8:1** on the weakest actual surface; decorative card/panel/divider hairlines **1.3–2.1:1** | Control borders 4.74:1 light, 5.23–6.46:1 dark (above band) |
| Structure stays neutral | Neutral surfaces, borders and text chroma ≈ 0; no tinted greys | Meets |
| Color is restrained and even | Solid semantic fills OKLCH chroma **≤ 0.15**; danger chroma **≤ 1.4×** accent chroma; per-role chroma difference between themes **≤ 0.04** | Dark success/danger 0.19–0.21; light danger 1.8× accent |
| Warning reads as amber | Warning fill hue **60–80°** with dark on-fill text, or a documented exception | Light warning hue 49° (brown) |
| Emphasis budget | At most **one** enabled solid primary per task group; solid danger at rest only where destruction is the main task (for example confirmation) | Some toolbars pair solid primary and solid danger |
| Selection is not action | Selected navigation and selected items use subtle selected styling, not solid primary fill | Active tab uses solid primary |
| Disabled recedes | Disabled controls neutral (chroma **≤ 0.03**), regardless of variant | Opacity on colored fills |
| Shallow framing | At most **two** bordered surfaces between a page section and a control; inner grouping uses dividers, spacing or subtle fill | Up to four in Activity |
| Visible headers have visible text | Every visible disclosure/section header shows a text label | Arguments bar can be blank |
| One shape per elevation level | Controls 5px, cards/panels 6px, **all** floating surfaces one radius | Floating 12px vs 6px |

**P — candidate values for rendered review** (computed, not adopted):

| Token | Current | Candidate | Key contrast |
| --- | --- | --- | --- |
| Light `--nodel-control-border` | `#737373` | `#808080` | 3.95:1 white; 3.11:1 on `#e4e4e4` |
| Dark `--nodel-control-border` | `#a3a3a3` | `#808080` | 3.34:1 on `#303030`; 4.13:1 on `#202020` |
| Dark `accent-fill` | `#0ea5e9` | `#44a4da` | 6.46:1 with `#171717` |
| Dark `success-fill` | `#22c55e` | `#6bba7c` | 7.63:1 |
| Dark `warning-fill` | `#f59e0b` | `#e4a658` | 8.45:1 |
| Dark `danger-fill` | `#ef4444` | `#ca6c65` | 4.99:1 |
| Light `warning-fill` / `on-warning` | `#b45309` / white | `#f59e0b` / `#171717` | 8.35:1 |

Any accepted change must keep the existing 3:1 boundary and 4.5:1 text/fill tests passing, retain token names and formats, and land as one coordinated, reviewed baseline update. Whether text-labelled secondary buttons must keep a 3:1 boundary (stricter than WCAG and Fluent) is a separate decision (assessment D-1).

## 4. Spacing, layout and alignment

### 4.1 Proposed approved scale (E/P)

| Values | Use |
| --- | --- |
| 0 | Flush composition; no invented interior gap |
| 2, 4 | Fine separation, small status detail, menu inset |
| 6, 10 | Existing optical/icon spacing; use deliberately, not as a new general rhythm |
| 8 | Related controls, icon/text group, compact toolbar gaps |
| 12 | Dense group padding, control-grid gaps, related field groups |
| 16 | Standard content/panel padding and related sections |
| 20 | Existing dialog padding and selected heading/action spacing |
| 24 | Major section gaps and medium page gutter |
| 28 | Existing larger type/control composition where required |
| 32 | Wide page gutter / larger section separation |
| 40, 48, 56, 64 | Large layouts or functional control geometry; not routine row padding |

This is a role-based subset of existing Tailwind values, not a replacement Tailwind spacing configuration. Fluent explicitly permits 2/6/10px optical adjustments. A value outside a 4px multiple is not automatically a defect.

**E:** Retain the shell maximum of 80rem and 16/24/32px responsive horizontal gutters; retain existing breakpoints (640, 768, 1024, 1280, 1536px). The 900px bindings stack boundary and smaller toolbar/overlay breakpoints are component-specific exceptions, not replacement global breakpoints.

**P:** Within the same control row, align single-line controls by vertical center; align a field and its action by control edge rather than by the top of the label. Align multi-line record content to the top. Use stable leading/trailing icon slots. Start-align text; right-align comparable numeric columns and use tabular numerals when appropriate. Do not reflow core pages solely to imitate a reference system.

**E:** Parent layout owns gaps. Preserve row/column structure, equal-cell `nodel-control-grid`, group labels/padding, and existing `fill`, viewport, bleed and safe-area rules. Do not add margin to every control to compensate for inconsistent parent spacing.

**P:** New local spacing should use the nearest approved role; record geometric necessities such as ring stroke offsets, native thumb dimensions, safe-area `max()` expressions, and text-relative inline-code padding as exceptions rather than rounding them blindly.

## 5. Typography

**E:** Retain the native sans stack in Tailwind and the `ui-monospace, SFMono-Regular, monospace` stack. No Segoe/Plex webfont dependency. The pinned screenshot font is test infrastructure, not the production font.

### Proposed approved type roles

| Role | Size / line height | Weight | Status |
| --- | --- | --- | --- |
| Caption / metadata | 12 / 16; 12 / 20 for wrapping metadata | 400; 600 for short labels | E |
| Dense technical content / preview | 13 / 20 | 400 | E |
| Admin field label, body, ordinary control | 14 / 20 | 400; 500 for controls; 600 for emphasis | E/P: primary-label consistency proposed |
| Reading/description body | 14 / 24 | 400 | E |
| Touch control / comfortable body | 16 / 24 | 400 or 500 | E |
| Small heading / title level 3 | 16 / 24 | 600 | E |
| Section heading / title level 2 | 18 / 28 | 600 | E |
| Larger text / intermediate heading | 20 / 28; public text `xl` remains 20 / 30 | 400 or 600 | E/X |
| Page heading / title level 1 | 24 / 32 | 600 | E |

- **E/X:** The standalone/base `.nodel-button-compact` treatment outside admin density uses 12/20; standalone/base custom `nodel-button size="sm"` uses 14/20. Both remain supported and must not be silently treated as identical type roles. Compound contexts can override them, including palette-grid 12/16 typography even on an explicitly sized child; see §6.1.
- **E/X:** CodeMirror keeps 13px and line-height 1.45 (approximately 18.85px), including density changes. Editor status uses its existing 13/16 treatment. Console/log output, code snippets, Markdown and large numeric/readout displays have content-specific typography.
- **E/X:** `.nodel-section-heading` and existing group labels may be uppercase. Do not globally lowercase this supported primitive. **P:** new sentence-length headings and form labels use sentence case; reserve uppercase for short scanning labels.
- **P:** Do not normalize all 13px text to 14px, all public text to Fluent's exact ramp, or every helper label to a heading. Heading level remains semantic, not a font-size choice.
- **P:** Density changes control metrics, not page titles or unrelated output text. Text zoom must not clip labels, values or actions; wrapping may increase actual control height.

## 6. Controls and density

### 6.1 Retained contracts (E)

The following is the **standalone/base sizing ladder**, plus the explicit administration host rules. These are CSS minimum heights, not guaranteed rendered heights. Compound-control contexts can override the base ladder as described immediately below.

| Context | Minimum height | Text | Horizontal padding |
| --- | --- | --- | --- |
| Semantic native `.nodel-button` | 44px | 14/20 | 12px |
| Semantic `.nodel-button-compact` | 36px | 12/20 | 8px |
| Custom `nodel-button size="sm"` | 36px | 14/20 | 10px |
| Custom `nodel-button size="md"` | 44px | 14/20 | 12px |
| Standalone custom `nodel-button` default / `lg` | 56px | 16/24 | 16px |
| Standalone single-line `.nodel-field` / compact | 44px / 36px | 14/20 | existing field padding |
| Eligible admin controls, default/compact | 36px | 14/20 | 8px |
| Eligible admin controls, touch | 56px | 16/24 | 12px |
| Public select trigger | 56px | 16/24 | 16px |

**E/X — existing and refined compound contexts:** fader-rail buttons with automatic size use a 36px minimum and 14/20 type; select-panel option buttons now use a 44px minimum and 14/20 type (raised from the historical 40px baseline); palette-grid buttons use a 48px minimum and 12/16 type (`20-public-controls.css:1371-1373,391-393,723-725`). Contextual selectors participate in the cascade against explicit size selectors: do not assume the base size table wins everywhere. Palette custom picker/value fields retain their existing 44px geometry. Preserve these contextual contracts.

Eligible hosts are exactly `nodel-console`, `nodel-actsig`, `nodel-log`, `nodel-params`, `nodel-bindings` and `nodel-editor`. Apply the existing density class to each host. Touch wins when both classes occur. An arbitrary ancestor wrapper is not a density API. Editor density affects editor-owned controls only, not CodeMirror internals.

### 6.2 Implemented sizing refinements and remaining review (I/P)

- **Implemented:** standalone single-line `.nodel-field` minimums are 44px standard and 36px compact, matching their semantic button counterparts. Textareas are excluded; administration host overrides remain 36/56px. The old 38/30px values describe the frozen pre-implementation source, not current behavior.
- **Implemented:** public select-panel options now have a 44px minimum (up from the historical 40px). Generic menu rows remain nominally 38px; no universal 44px claim is made for admin menu rows. The select trigger remains 56px, and no authored density attribute was added.
- **Implemented, scoped hit-region changes:** toast close, description toggle, and theme-switch button have larger tested hit regions while retaining their glyph/track geometry. Fader nudges and specialized compound controls remain separate; do not assume all small controls have been enlarged or certified.

**Accessibility distinction:** 44px is the proposed ordinary touch-target policy and 56px the existing standalone/base primary custom-button minimum, subject to §6.1's compound contexts. WCAG 2.2 AA target size uses a separate 24×24 CSS-pixel criterion with defined spacing/inline/equivalent/native/essential exceptions. Height alone, a glyph's bounding box, or a 24px circle does not establish conformance. Check the actual target and neighboring targets.

**X:** Multiline editors, checkbox/radio glyphs, native pickers/ranges and specialized fader/pad geometry are not forced into a generic rectangular button. A small glyph still needs an adequate operable label/hit region. Preserve the deliberate bindings selection column and inset open-node action geometry.

## 7. Borders, radii and elevation

| Role | Proposed approved value | Status |
| --- | --- | --- |
| Routine divider/control/surface border | 1px | E |
| Outline variant / specialized strong stroke | 2px | E |
| Ordinary focus | 2px visible ring; inset where clipping requires it | E |
| Increased-contrast/forced-color focus | 3px outline, normally 2px offset; existing inset disclosure/list treatment retained | E/P: complete coverage |
| Control radius | `--nodel-radius-control: 5px` | E |
| Card / panel radius | `--nodel-radius-card/panel: 6px` | E |
| Popover radius | `--nodel-radius-popover: 0.75rem` (12px) | E; P: apply one floating radius to popovers, dialogs and toasts (8px or 12px, decision required) |
| Connected interior rows / flush edges | 0 where the collection owns the outer radius | E |
| Switch tracks, round indicators, pills | Full/pill geometry | X |

**E:** Card, panel, resting control and active-control shadow tokens resolve to `none`. A component consuming such a token is not inconsistent simply because the token currently disables elevation.

Retain the existing floating shadow recipes:

- Light popover: `0 24px 70px -24px rgb(0 0 0 / .24), 0 8px 24px -16px rgb(0 0 0 / .16)`.
- Dark popover: `0 24px 70px rgb(0 0 0 / .48), 0 8px 24px rgb(0 0 0 / .32)`.
- Editor status: `0 .5rem 1.5rem rgb(0 0 0 / .12)` light, `.55` alpha dark.

**P:** Document tactile fader-thumb/switch-thumb shadows separately instead of copying them to ordinary controls. If retained, make repeated shadow roles theme-aware without removing established author overrides. Do not add Fluent's entire elevation ramp.

**P:** A workbench region should have one dominant surface owner. Existing nested schema cards and binding record cards are not automatically removed: inspect their grouping purpose before changing borders. No page restructuring is part of this proposal.

## 8. Interaction and accessibility states

| State | Required presentation and behavior if this specification is adopted |
| --- | --- |
| Rest | Enabled controls identifiable without hover; passive cards do not look like inert buttons |
| Hover | Optional enhancement using existing tokens; never the only action affordance |
| Pressed | Existing active border/fill/filter; 1px translation allowed on applicable controls, not layout reflow |
| Selected / checked | Persistent state plus existing semantic/ARIA feedback; distinct from transient press |
| Focus-visible | Visible keyboard indicator on the actual focus target, not just its wrapper; independent of hover/selection |
| Disabled | Existing disabled semantics and tokenized opacity; no activation, no fake disabled styling alone. **P:** solid variants use one neutral disabled appearance instead of faded tone color |
| Busy | Stable geometry and progress/status semantics; do not conflate with successful completion |
| Read-only | Content remains readable/selectable where supported; not globally faded as disabled |
| Error / invalid | Error text plus semantic cue; retain values and recovery actions, not color alone |
| Offline / unavailable | Existing authored-modal versus core-overlay policy; retain drafts and focus behavior |
| Loading / empty | Explicit contextual text; do not show empty data as successful loaded state |

**E:** Solid-button filters remain `.95/.9` for light hover/press and `1.05/1.1` for dark hover/press. Check on-fill contrast after filtering, not just the raw token pair.

**E/P:** Retain the named opacity values: `disabled = .55`, `faint = .60`, `muted = .65`, `attention = .72`. These are presentation roles, not contrast guarantees. `attention` is used for busy feedback; `faint`/`muted` must not hide necessary information on enabled actions. Avoid compounded opacity on both a host and its child unless the resulting contrast and state distinction are explicitly verified.

**P:** Use 4.5:1 for ordinary text and 3:1 for large text under WCAG's definition; essential non-text indicators and identifying UI information need applicable 3:1 contrast. Do not require every decorative hairline to reach 3:1. Disabled controls have relevant exceptions, but readable error/help content does not become exempt because it sits beside one.

**E/P:** Forced colors uses system Canvas/CanvasText, Highlight/HighlightText and visible outlines, without reliance on box shadows. Audit each actual focus target; a selector's presence or absence alone is not proof of failure. `forced-color-adjust: none` is restricted to reviewed content/state exceptions, never a blanket page workaround.

**E/P:** Theme transition is 200ms/ease. Reduced motion must suppress nonessential transitions/animations after the full cascade, including component-level transition utilities. Do not rely on screenshots with animations disabled to prove this. Functional progress can remain only with a reviewed non-motion alternative.

**P:** Preserve usability at 320 CSS-pixel reflow and 200% text enlargement, with separate browser-zoom checks. Local scrolling for genuinely two-dimensional tables, logs and editors is permitted; accidental page-wide overflow, clipped focus and inaccessible trailing actions are not.

## 9. Semantic primitive rules

| Primitive / variants | Rule |
| --- | --- |
| `.nodel-button`; primary, success, info, warning, danger | Action surface; use tone semantically; retain proper native button/link/label semantics |
| soft, outline, ghost, link button variants | Emphasis treatments, not new actions; keep focus/disabled/pressed feedback; link-styled actions remain actions |
| compact/touch button styling | Respect the context-specific ladder in §6; internal classes do not become new authoring APIs |
| `.nodel-field`, compact | Single-line alignment proposal in §6; labels/errors outside the value; preserve native select affordance |
| `.nodel-link` | Underlined readable navigation; retain visited/browser semantics where applicable and safe URL handling |
| `.nodel-choice` | Native 16px glyph may remain; label/hit area and checked/indeterminate/disabled semantics matter |
| `.nodel-card`, `.nodel-panel` | Passive flat containers, no universal built-in padding added to break existing composition |
| `.nodel-popover` | Opaque floating surface, clipped/scrollable content as appropriate, tokenized shadow, visible focused items |
| `.nodel-list`, `.nodel-list-item` | One bordered collection with divided flat rows; standalone rows retain their distinct boundary; grouped rows retain at least 44px minimum |
| `.nodel-menu-item`, active | Menu/action row, selected fill distinct from hover; audit disabled and forced-color behavior rather than borrowing card styling |
| `.nodel-section-heading` | Existing short uppercase scanning label; not a general page-title style |
| `.nodel-alert`, sm/md, danger and existing warning treatment | Contextual status/error surface; existing dashed neutral versus solid semantic border; warning internal usage is not automatically a new public export |
| `.nodel-toast-host`, `.nodel-toast` and state treatments | App-level feedback, not a panel; tokenized floating elevation; readable message/detail and reachable dismissal |
| `.is-disabled`, `.is-unreachable`, `.is-active`, `.is-busy` where supported | Preserve each component's existing meaning and event behavior; do not generalize every internal state class to all components |

## 10. Component-specific rules

| Family | Rules and permitted exceptions |
| --- | --- |
| App, toolbar, page, row, column, footer | Existing shell and responsive behavior; toolbar/footer stay in flow unless explicitly fixed; safe-area reservation exactly once; no new grids |
| Control grid, control space, group, template | Grid owns equal cells; `nodel-control-space` is deliberate empty geometry; group owns label/surface/padding; template stays structural, not a new visual wrapper |
| Button, toggle, segmented, select | Preserve child-aware composition, state/action contracts and keyboard operation; no wrapper cards added; connected segment seams do not get independent card radii |
| Stepper, pad, fader | Keep value, orientation, momentary/nudge behavior and focus ownership; directional pad shapes and fader geometry are functional exceptions; separately audit target sizes |
| Meter, readout, status indicator, status | Read-only states are not buttons; preserve range/zone/partial/unknown distinctions; rings and tracks may use geometric strokes outside the surface scale |
| Palette | Preserve preset selection, optional native picker, accessible/visible-label rules, readonly/editable/hidden value feedback and select/live/commit phases; swatch colors are authored content, not theme surfaces; selected state needs a non-color cue and each operable swatch needs a verified target; keep no-build composition with child buttons |
| Image, icon, QR, host icon | Preserve aspect ratios/fallbacks/accessible names; QR remains black on white with quiet zone and scoped forced-color exemption; host identicon colors are generated content |
| Text, title, Markdown, clock | Preserve size/level APIs and sanitized content; monospace/tabular numbers for technical time/value output; Markdown hierarchy is content, not shell typography |
| Collapse, description, theme toggle | Native disclosure and plain-text preview contract; open summary inherits owner surface; track/glyph dimensions are distinct from actual hit-region targets |
| Shortcut | Nonvisual, no box/spacing/accessibility-tree contribution added; preserve existing discoverability responsibility |
| Node list, add node, node menu, link | Core directories are flat on the page canvas with centered, full-width link targets and counts below the controls. Local rows show only names, with the host once in the count. Network rows retain the decorative identicon left of stacked name and host text at every width; a broken-link glyph with a text alternative marks a failed probe without disabling navigation. Underline only navigable node names, retain safe-link and destructive-confirmation boundaries, and avoid row replacement on ordinary refresh. This 2026-12-10 direction does not reinterpret earlier design-audit evidence. |
| Console, activity log, host log | Compact readable technical output, restrained secondary timestamps, wrapping/scrolling appropriate to content; do not enlarge output merely because controls use touch density |
| Actions/signals, parameters, schema forms | Preserve schema hierarchy, lazy materialization, nested disclosures and labels; normalize repeated action/field alignment, not schema semantics |
| Bindings | Retain bulk/filter/selection/dirty/saved-state distinctions, column alignment and mobile stacking; proposed primary-label cleanup must not obscure saved versus draft status |
| Editor, toolkit editor | Token-backed syntax/selection/cursor colors; density does not resize CodeMirror panels or typography; editor status/drop overlays are justified elevation exceptions |
| Diagnostics, diagnostic charts, toolkit reference | Dense readable rows, aligned numeric values and labels; series colors and technical examples are specialized content, not general action-tone precedents |
| Confirmation, connectivity, toast hosts | Existing focus trap/restoration and overlay policy; viewport-constrained dialogs with reachable actions; floating elevation, not card styling copied indiscriminately |
| Component catalogue | Demonstrates existing contract, not a separate design system; light/dark comparison and state examples must be explicit; retain fixed-dark starter and memory-only demos without leaking private markers into copied markup |

## 11. Exception and change governance

### Retain as bounded intentional exceptions (X)

1. Public component-specific sizing and geometry; CodeMirror metrics; multiline/native controls.
2. QR's fixed black/white symbol and quiet zone; authored media, color swatches, host identicons and chart series colors.
3. D-pad directional corners, circular/pill shapes, ring strokes and spatial track geometry.
4. Markdown/code typography, inline-code padding and content-driven wrapping.
5. Transparent open disclosures and child-control shells whose parent owns the surface.
6. Floating overlays/backdrops and editor feedback; explicit authored background imagery/brightness.
7. Fixed-dark quickstart, catalogue-only runtime and multiple equally prominent variant examples.
8. Component-specific breakpoints and safe-area/viewport calculations.

An exception does **not** waive accessible names, keyboard operation, focus visibility or applicable contrast. Small existing independent targets, token-bypassing shadows and missing audit coverage are **review items**, not permanent exceptions by default.

**P:** Each automated exception must record rule ID, exact path/selector/property or fixture/target, reason, owner, evidence, review date and removal condition (or permanent rationale). Reject wildcard exemptions such as “all public controls” or “all third-party CSS.” Stale and unused exceptions should be reported.

### Approval sequence

1. Accept or amend the retained values, semantic roles and exception boundaries.
2. Approve the audit as report-only development tooling; establish complete fixture/rule coverage and review existing deviations.
3. Separately approve focused refinements: field alignment, small touch targets, contrast/focus/motion fixes, type-role cleanup and narrowly scoped tokenization.
4. Implement only approved refinements with focused tests, contract/no-build verification and reviewed screenshots. Never automatically bless observed values or update visual baselines to make an audit pass.
5. Review every visual baseline change against the aesthetic checklist in the [audit proposal §5A](docs/design-compliance-audit.md#5a-aesthetic-consistency-guardrails), on the design review sheet in light and dark, and periodically with production system fonts.

No global radius/palette replacement, framework migration, page redesign, topology work or public-contract change is authorized by this draft.

## 12. Reference basis

Official guidance consulted on 2026-11-29:

- Fluent 2: [tokens](https://fluent2.microsoft.design/design-tokens), [layout and spacing](https://fluent2.microsoft.design/layout), [typography](https://fluent2.microsoft.design/typography), [color](https://fluent2.microsoft.design/color), [shapes](https://fluent2.microsoft.design/shapes), [elevation](https://fluent2.microsoft.design/elevation), [accessibility](https://fluent2.microsoft.design/accessibility), [buttons](https://fluent2.microsoft.design/components/web/react/core/button/usage).
- Carbon: [spacing](https://carbondesignsystem.com/guidelines/spacing/overview/), [productive typography](https://carbondesignsystem.com/guidelines/typography/overview/), [data tables](https://carbondesignsystem.com/components/data-table/usage/).
- W3C: [target size minimum](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html).

The numeric choices in this draft are Nodel decisions, not claims that Fluent or Carbon mandates those values. Existing accessibility contracts remain authoritative; the proposed WCAG 2.2 audit coverage is not a certification of current conformance.

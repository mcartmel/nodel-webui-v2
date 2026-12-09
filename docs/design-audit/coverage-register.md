# Design audit coverage register — `4ae4107-r1`

Frozen application revision `4ae41074f1071a99ca84691f7438ff6377c675c2`; [build provenance](../../build/design-audit/4ae4107-r1/provenance.json). This register separates **assertion coverage** from **execution on those assets**. `covered` means the linked assertion checks the stated slice, but no execution on this frozen run was reconciled for that row. `verified` adds a retained passing result for the exact slice. `missing` names a check not established in this reconciliation, not necessarily a product defect. `excepted` is a bounded design exception, not an automated waiver; `not-applicable` is a nonvisual role. No manual session (S1–S4) is attributed to these rows. Post-baseline remediation coverage and per-finding outcomes are mapped separately in the [implementation register](implementation.md); that mapping does not rewrite these frozen cases, counts, retained artifacts, or validator contract.

Each ID names an inventory item, variant/role, state and fixture/project context. The old `CSS/TW/PR/CC/RT/CAT/NB-NN` prefixes are retained as ancestry, **not** counted as cases. The rows are positive scope with specific gap sentinels, not a Cartesian product. Unlisted variants, states, projects and their combinations are not reconciled. Build-source cases have no rendered state. Snapshot capture, emitted records and plain visibility are not visual-policy assertions.

**Browser contexts:** L = default-suite `chromium-light-desktop` (1440×1000); D = `chromium-dark-desktop` (1440×1000); M = `chromium-light-mobile` (390×844, touch unless overridden); F = `chromium-forced-colors` (1440×1000 light scheme, forced colors active). Pilot L/F use the [isolated config](../../playwright.design-audit.config.ts), not the default suite. Explicit width/media overrides take precedence. L is used as a single mapped project where a spec also runs elsewhere. D does not imply forced colors or high contrast. The default reduced-motion request does not prove reduced transitions. Firefox/WebKit, native pickers, real OS forced-color palettes, production fonts, AT and browser zoom remain outstanding except where explicitly scoped.

## Retained pilot evidence

**10/10 expected, no unexpected/flaky/skipped:** five instances apiece in Chromium light desktop and forced colors. The [retained JSON report](../../build/design-audit/4ae4107-r1/pilot-validator-fix-20261203T0140Z/playwright-report.json) is local/ignored; it embeds per-test `design-audit-*` JSON, `pilot-card-*` JSON and three fixture PNGs per project. The run metadata links the frozen revision and provenance. Inventory IDs below reference the retained card by fixture/project. `verified` here means the assertions ran successfully, not that their report-only findings passed a compliance gate.

| Retained card(s) | Exact verified result scope |
| --- | --- |
| `DA-PILOT-NODE-LIST` | Two local row anchors and ready app; records emitted and local-only request check; no network-tab, each row's identity, or target-level focus/contrast pass. |
| `DA-PILOT-CONFIG-BINDINGS` | Active/visible Config page, app ready and two rendered binding rows; records emitted, not dirty/error/save variants or both density tiers. |
| `DA-PILOT-TOUCH-AUTHORED` | Ready shell and seven custom control hosts visible on a fixture that references stable assets; no REST. This is an authored touch *composition at desktop viewport*, not touch/mobile input, minimum hit-size, state transitions or all compound controls. |
| `DA-PILOT-SPECIMEN-GOOD`, `-BAD`, `-EXCEPTED`, `-FOCUS` | Injected mechanics only: bad hit/contrast warning, no good warning, exact `DOM-PILOT-HIT-001` tagging; bad specimen outline check is conditional on active forced colors. No production waiver. |
| `DA-PILOT-FORCED-COLORS-FOCUS` | Injected/native button; in F asserts media active, actual Tab target focused and `2px solid` outline. The L instance emits a record but does not assert that outline. |

The earlier aggregate-only 4/4 report, overwritten by discovery, is superseded. The retained 10/10 report predates improved calibration; the source-rule IDs printed there are not joins to actual source findings.

**Separate calibration follow-up:** The planned stronger target identification, matched positive/negative/exception mechanics and actual source links are now in the sibling [calibrated pilot report](../../build/design-audit/4ae4107-r1/pilot-calibrated/playwright-report.json) and [source report](../../build/design-audit/4ae4107-r1/source-calibrated/source-audit.json). The calibrated pilot reports **15/15 expected** in Chromium light desktop, dark desktop and forced colors. It points the three app cards at their matching source specimen results; in-memory mechanics have no production source counterpart. The `verified` case IDs below deliberately reference the earlier 10/10 report, not a merger of the two runs. Neither run certifies the app collectors' candidate findings as compliance passes.

## CSS modules and aliases

CSS inventory follows [the eight ordered imports](../../src/styles.css#L1-L8); TW inventory is the explicit [Tailwind extension](../../tailwind.config.ts#L8-L64). Color rows ask for a rendered-role/alias check on the named surface, not mere alias existence. Shapes/shadows ask for a property-to-role assertion rather than just checking the box is visible.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| CSS-01-order | 00-tokens-base.css | base module | import position | source entry | covered | [Inventory validator](../../scripts/design-audit/validate-coverage-register.mjs) compares the eight ordered CSS imports against the eight source-slot rows; not a built-cascade check. |
| CSS-01-cascade | 00-tokens-base.css | neutral surface token | initial light | L, published CSS | missing | Verify winning base and subsequent layer values, not import text. |
| CSS-02-order | 10-semantic-foundation.css | semantic foundation | import position | source entry | covered | Validator compares ordered import slot 2. |
| CSS-02-pressed | 10-semantic-foundation.css | primary solid button treatment | pointer down | L, Buttons native sample | covered | [PR-01-l-primary-down](#semantic-primitives) asserts contrast of pressed fill and text. |
| CSS-03-order | 20-public-controls.css | public controls | import position | source entry | covered | Validator compares ordered import slot 3. |
| CSS-03-grid | 20-public-controls.css | equal-cell public grid | resting | L, 480×480 viewport fixture | covered | [viewport-page-layout:70–100](../../e2e/viewport-page-layout.spec.ts#L70-L100) compares six heights (within 1px), all >100px, and three row tops. |
| CSS-04-order | 25-backgrounds.css | backgrounds | import position | source entry | covered | Validator compares ordered import slot 4. |
| CSS-04-pattern | 25-backgrounds.css | concentric-wave pseudo-element | strength 40 | L, mutated catalogue app | covered | [backgrounds:284–320](../../e2e/backgrounds.spec.ts#L284-L320) asserts `::after` opacity 0.4 and 540×360px texture size. |
| CSS-04-forced | 25-backgrounds.css | decorative pattern | forced-color suppression | F, same authored pattern | missing | Background test skips F; does not measure pattern suppression there. |
| CSS-05-order | 30-semantic-surfaces.css | surface primitives | import position | source entry | covered | Validator compares ordered import slot 5. |
| CSS-05-divider | 30-semantic-surfaces.css | local collection divider | resting | L, populated local node list | covered | [node-list.visual:225](../../e2e/node-list.visual.spec.ts#L196-L225) requires first adjacent row border-top 1px. |
| CSS-06-order | 40-core-administration.css | admin scopes | import position | source entry | covered | Validator compares ordered import slot 6. |
| CSS-06-params-touch | 40-core-administration.css | params text field | focused draft when touch class applied | L, live authored admin | covered | [admin-control-density:487–497](../../e2e/admin-control-density.spec.ts#L487-L497) asserts same DOM input, value and focus, size 56px. |
| CSS-06-conflict | 40-core-administration.css | both density classes | resting | L, editor with compact + touch | missing | Isolated density toggles do not establish conflict/precedence for both classes. |
| CSS-07-order | 50-editor-third-party.css | editor adapters | import position | source entry | covered | Validator compares ordered import slot 7. |
| CSS-07-editor-search | 50-editor-third-party.css | CodeMirror search panel | open with touch class | L, `script.py` editor | covered | [editor-refinements:168–213](../../e2e/editor-refinements.spec.ts#L168-L213) requires search controls' box/font/line-height unchanged from pre-density baseline. |
| CSS-07-dark-syntax | 50-editor-third-party.css | CodeMirror syntax token | selected source | D, `script.py` editor | missing | No mapped selected syntax/selection contrast check. |
| CSS-08-order | 90-accessibility.css | accessibility overrides | import position | source entry | covered | Validator compares ordered import slot 8. |
| CSS-08-button-f | 90-accessibility.css | default gallery button | Tab focus | F, Buttons | covered | [theme-preferences:514–520](../../e2e/theme-preferences.spec.ts#L514-L520) asserts 3px outline and unclipped focus. |
| CSS-08-field-hc | 90-accessibility.css | native Appearance field | focused | L, emulated contrast more if supported | covered | [theme-preferences:78–80,401–416](../../e2e/theme-preferences.spec.ts#L401-L416) calls the 3px outline assertion on the field. |
| CSS-08-toggle-motion | 90-accessibility.css | public toggle thumb | state transition | L, reduced motion | missing | Need computed transition and comparison to normal motion. |
| TW-01-bg | bg | page canvas | resting | L, default authored app | missing | Trace rendered page canvas to alias independent of surface. |
| TW-01-fg | fg | body text | resting | D, authored plain paragraph | missing | Trace actual paragraph foreground to alias. |
| TW-01-surface | surface | passive card fill | resting | L, nested card | missing | Compare card fill to this alias. |
| TW-01-surfaceRaised | surfaceRaised | popover fill | open | D, toolbar menu | missing | Compare floating popover fill to elevated alias. |
| TW-01-muted | muted | secondary label | resting | L, Config helper text | missing | Separate semantic foreground assignment from legibility ratio. |
| TW-01-border | border | decorative separator | resting | D, local node collection | missing | 1px width assertion does not establish border alias. |
| TW-01-accent | accent | active inline link foreground | resting | D, Markdown link | missing | Compare actual link to accent alias. |
| TW-01-accentFill | accentFill | solid primary fill | pressed | L, native Buttons sample | missing | Contrast sample does not assert the aliased color through brightness filter. |
| TW-01-onAccent | onAccent | solid primary label | resting | D, native Buttons sample | missing | Verify label adopts the on-fill alias. |
| TW-01-info | info | informational text | resting | D, status card | missing | Verify text role, not fill token. |
| TW-01-infoFill | infoFill | informational button fill | hover | L, native Buttons sample | missing | Verify the source of filtered fill; contrast alone is not alias identity. |
| TW-01-onInfo | onInfo | informational button label | resting | L, native Buttons sample | missing | Verify label assignment. |
| TW-01-backdrop | backdrop | modal scrim | open | D, warning confirmation | missing | Verify resolved translucent scrim and composition. |
| TW-01-danger | danger | error help text | invalid | L, binding target | missing | Verify error text role separately from field border. |
| TW-01-dangerFill | dangerFill | destructive button fill | resting | D, confirmation dialog | missing | Verify enabled fill role. |
| TW-01-onDanger | onDanger | destructive button label | resting | D, confirmation dialog | missing | Verify corresponding on-fill role. |
| TW-01-dangerBg | dangerBg | error surface | visible | L, lazy-component failure | missing | Verify alert background role. |
| TW-01-dangerBorder | dangerBorder | error border | invalid + focused | L, schema input | missing | Verify error border independently of focus ring. |
| TW-01-focus | focus | ordinary focus ring | Tab focus | D, default standalone button | missing | Verify color role, not presence alone. |
| TW-01-statusOff | statusOff | inactive status mark | off | L, status fixture on card | missing | Existing contrast minimum does not assert alias identity. |
| TW-01-success | success | success status text | success | D, status block | missing | Verify foreground role apart from on-fill. |
| TW-01-successFill | successFill | success action fill | pressed | L, native Buttons sample | missing | Verify alias before brightness is applied. |
| TW-01-onSuccess | onSuccess | success action label | resting | L, native Buttons sample | missing | Verify on-fill label role. |
| TW-01-warning | warning | partial-copy warning text | visible | D, Add Node | missing | Verify warning foreground on actual warning surface. |
| TW-01-warningFill | warningFill | warning action fill | hover | D, native Buttons sample | missing | Verify alias identity under filtering. |
| TW-01-onWarning | onWarning | warning action label | resting | L, native Buttons sample | missing | Verify on-fill label role. |
| TW-02-control | control | control corner | resting | L, standalone native button | missing | Compare resolved radius to control role. |
| TW-02-card | card | card corner | resting | D, nested passive card | missing | Compare resolved radius to card role. |
| TW-02-panel | panel | panel corner | open | L, disclosure panel | missing | Compare outer radius to panel role, not summary inner corners. |
| TW-02-popover | popover | popover corner | open | D, selected menu | missing | Verify floating radius in production menu. |
| TW-03-card | nodel-card | passive shadow | resting | L, standalone card | missing | Verify explicit flat role in resolved cascade. |
| TW-03-control | nodel-control | tactile shadow | resting | D, outline button | missing | Measure resolved ordinary shadow. |
| TW-03-control-active | nodel-control-active | tactile shadow | pressed | L, native button | missing | Match the resolved active shadow role. |
| TW-03-panel | nodel-panel | passive panel shadow | resting | D, administration panel | missing | Compare resolved shadow by exact surface. |
| TW-03-popover | nodel-popover | floating shadow | open | D, select popover | missing | Verify alias role rather than screenshot similarity. |
| TW-03-editor-status | nodel-editor-status | status overlay shadow | visible | L, editor drop target | missing | Verify status-only elevation role. |
| TW-04-13 | 13 | 13px/20px type | resting | L, helper text | missing | Compare size and line box together. |
| TW-04-sans | sans | system UI stack | long label wrap | Windows, Segoe UI | missing | Pinned Linux fixture is not a production-font rendering check. |
| TW-04-mono | mono | code stack | long script line | macOS, system monospace | missing | Family-name match alone does not verify platform metrics. |
| TW-05-disabled | disabled | 0.55 opacity | disabled + hover | D, solid custom button | missing | Measure effective opacity and suppressed hover. |
| TW-05-faint | faint | 0.60 opacity | enabled | L, action Copy icon | missing | Measure compounded enabled-icon contrast on actual fill. |
| TW-05-muted | muted | 0.65 opacity | unreachable | D, network node row | missing | Measure effective text opacity on collection backdrop. |
| TW-05-attention | attention | 0.72 opacity | waiting | L, busy admin action | missing | Check resulting text and spinner visibility in owning group. |

## Semantic primitives

Source inventory: [DESIGN §9](../../DESIGN.md#9-semantic-primitive-rules), [`10-semantic-foundation.css`](../../src/styles/10-semantic-foundation.css) and [`30-semantic-surfaces.css`](../../src/styles/30-semantic-surfaces.css). `Solid probe` below is the exact [native Buttons fixture and state loop](../../e2e/catalogue.accessibility.spec.ts#L516-L558): it creates one button for each named tone, samples fill vs. adjacent pixels ≥3:1 and brightness-adjusted text vs. fill ≥4.5:1; hover is via `hover()`, pressed via pointer-down before capture. This is not a custom-element, disabled, keyboard, or admin test.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| PR-01-l-primary-rest | .nodel-button | primary solid | resting sample | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-primary-hover | .nodel-button | primary solid | hover | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-primary-down | .nodel-button | primary solid | pointer down | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-info-rest | .nodel-button | info solid | resting sample | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-info-hover | .nodel-button | info solid | hover | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-info-down | .nodel-button | info solid | pointer down | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-success-rest | .nodel-button | success solid | resting sample | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-success-hover | .nodel-button | success solid | hover | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-success-down | .nodel-button | success solid | pointer down | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-warning-rest | .nodel-button | warning solid | resting sample | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-warning-hover | .nodel-button | warning solid | hover | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-warning-down | .nodel-button | warning solid | pointer down | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-danger-rest | .nodel-button | danger solid | resting sample | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-danger-hover | .nodel-button | danger solid | hover | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-l-danger-down | .nodel-button | danger solid | pointer down | L, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-primary-rest | .nodel-button | primary solid | resting sample | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-primary-hover | .nodel-button | primary solid | hover | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-primary-down | .nodel-button | primary solid | pointer down | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-info-rest | .nodel-button | info solid | resting sample | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-info-hover | .nodel-button | info solid | hover | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-info-down | .nodel-button | info solid | pointer down | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-success-rest | .nodel-button | success solid | resting sample | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-success-hover | .nodel-button | success solid | hover | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-success-down | .nodel-button | success solid | pointer down | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-warning-rest | .nodel-button | warning solid | resting sample | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-warning-hover | .nodel-button | warning solid | hover | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-warning-down | .nodel-button | warning solid | pointer down | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-danger-rest | .nodel-button | danger solid | resting sample | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-danger-hover | .nodel-button | danger solid | hover | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-d-danger-down | .nodel-button | danger solid | pointer down | D, Solid probe | covered | Both contrast thresholds. |
| PR-01-danger-disabled | .nodel-button | danger solid | disabled + hover | D, admin action | missing | No matched actual disabled admin target with hover and chroma checks. |
| PR-01-primary-focus | .nodel-button | primary solid | Tab focus | F, public primary | missing | Forced-color gallery checks resting primary fill and focuses default, not primary. |
| PR-02-default | .nodel-button | standard tier | resting | L, native tier fixture | covered | [control-layout-parity:245–270](../../e2e/control-layout-parity.spec.ts#L245-L270) asserts min-height 44px and box ≥44px. |
| PR-02-compact | .nodel-button-compact | compact tier | resting | L, native tier fixture | covered | Same tier assertion, 36px. |
| PR-02-touch | .nodel-button-touch | touch tier | resting | L, native tier fixture | covered | Same tier assertion, 56px. |
| PR-02-soft | .nodel-button | soft info | hover | D, public gallery | missing | Need fill/text/border comparison for the soft role. |
| PR-02-outline | .nodel-button | outline danger | Tab focus | F, public gallery | missing | Need visible unclipped outline on tested variant. |
| PR-02-ghost | .nodel-button | ghost | disabled + hover | L, admin secondary action | missing | Verify disabled styling and no hover emphasis. |
| PR-02-link | .nodel-button | link treatment | pointer down | L, public button action | missing | Verify pressed affordance without mistaking it for navigation. |
| PR-03-field | .nodel-field | native unscoped field | resting | L, raw density fixture | covered | [admin-control-density:142–154](../../e2e/admin-control-density.spec.ts#L142-L154) asserts unscoped Public field is 38px. |
| PR-03-field-invalid | .nodel-field | params schema field | disabled + injected invalid | L, live admin 320×800 | covered | [admin-control-density:574–588](../../e2e/admin-control-density.spec.ts#L574-L588) asserts 36px height only after injecting both attributes, not natural validation style or visible error. |
| PR-03-field-compact | .nodel-field | unscoped compact text | invalid + focus | D, authored form | missing | Verify error cue and ring together outside admin overrides. |
| PR-03-link | .nodel-link | live navigational anchor | Tab focus | L, Links gallery | covered | [theme-preferences:467–472](../../e2e/theme-preferences.spec.ts#L467-L472) asserts focus is visible/unclipped via [helper](../../e2e/theme-preferences.spec.ts#L73-L75). |
| PR-03-choice | .nodel-choice | native choice | focused | L, Appearance/contrast more if supported | covered | [theme-preferences:401–416](../../e2e/theme-preferences.spec.ts#L401-L416) calls the 3px outline assertion. |
| PR-03-choice-mixed | .nodel-choice | indeterminate checkbox | mixed + disabled | F, authored form | missing | Measure forced-color mark distinguishability and disabled cue. |
| PR-04-card | .nodel-card | passive container | resting | D, card nested in group | missing | Verify card stays flat and compare local padding ownership. |
| PR-04-panel | .nodel-panel | passive container | resting | L, Config form panel | missing | Verify panel elevation distinct from overlay surface. |
| PR-04-popover | .nodel-popover | floating toolbar menu | open | L, DisplayContent 800×400 | covered | [catalogue-navigation:41–73](../../e2e/catalogue-navigation.spec.ts#L41-L73) asserts viewport containment, scrolling and final item's box reachability, not radius/shadow. |
| PR-05-list | .nodel-list | local collection | resting | L, `/nodes.html#Locals` | covered | [node-list.visual:196–225](../../e2e/node-list.visual.spec.ts#L196-L225) asserts first adjacent divider is 1px. |
| PR-05-row | .nodel-list-item | grouped local row | resting | L, `/nodes.html#Locals` | covered | Same source checks rows ≥44px, transparent and without individual border/radius/shadow. |
| PR-05-row-hover | .nodel-list-item | grouped local row | hover | L, local node collection | covered | [node-list.visual:299–322](../../e2e/node-list.visual.spec.ts#L299-L322) asserts visible rail, no border/shadow. |
| PR-05-row-standalone | .nodel-list-item | standalone row | current | D, authored standalone | missing | Verify distinct border and selection cue outside collection. |
| PR-06-menu-active | .nodel-menu-item | active navigation item | selected, menu open | F, Controls group | covered | [catalogue.visual:426–447](../../e2e/catalogue.visual.spec.ts#L426-L447) requires system Highlight background. |
| PR-06-menu-focus | .nodel-menu-item | first item | Tab focus | L, Controls group | covered | [theme-preferences:484–487](../../e2e/theme-preferences.spec.ts#L484-L487) calls the unclipped focus helper. |
| PR-06-menu-f-focus | .nodel-menu-item | unselected item | Tab focus | F, open menu | missing | Selected fill is not an actual focused-item ring assertion. |
| PR-07-sm | .nodel-alert | small neutral | visible | L, embedded component help | missing | Verify dashed neutral frame and text on surrounding surface. |
| PR-07-md | .nodel-alert | medium neutral | visible | D, standalone alert | missing | Verify padding/line-height at medium tier. |
| PR-07-danger | .nodel-alert | danger | visible | L, lazy chunk failure | missing | Verify alert's resolved danger frame and text contrast; role alone is insufficient. |
| PR-07-warning | .nodel-alert | warning treatment | visible | D, partial-copy warning | missing | Verify its warning border/text roles, not just its message. |
| PR-08-toast | .nodel-toast | persistent success | visible | L, public `nodel-toast` dispatch | covered | [catalogue.visual:287–296](../../e2e/catalogue.visual.spec.ts#L287-L296) asserts visible success toast and compares toast screenshot. Does not click Dismiss. |
| PR-08-host | .nodel-toast-host | shell overlay container | visible + populated | M, authored app | missing | Verify host placement and constrained viewport containment. |
| PR-08-dismiss | .nodel-toast | dismiss button | keyboard focus | M, app overlay | missing | Assert target reachability and unclipped focus at small width. |
| PR-09-heading | .nodel-section-heading | scanning label | long content | D, dense admin group | missing | Verify wraps without clipping at 200% text size. |
| PR-10-busy | .is-busy | gallery action | busy after click | L, Buttons size/state gallery | covered | [catalogue.visual:262–270](../../e2e/catalogue.visual.spec.ts#L262-L270) asserts `.is-busy` on target button. |
| PR-10-unreachable | .is-unreachable | network node row | unavailable | L, network collection | covered | [node-list.visual:245–250](../../e2e/node-list.visual.spec.ts#L245-L250) asserts exactly one unreachable row. |
| PR-10-active | .is-active | selected control hook | selected | L, standalone custom button | missing | Do not infer this class from a data/ARIA-only assertion. |
| PR-10-disabled | .is-disabled | disabled owning hook | disabled + hover | D, custom toggle | missing | Verify class and suppressed interaction on the actual target. |

## Component contracts

Canonical items are the [registry](../../src/component-contract/registry.ts#L60-L155) and its five owners: [layout](../../src/component-contract/custom-layout.ts), [controls](../../src/component-contract/custom-controls.ts), [content](../../src/component-contract/custom-content.ts), [core](../../src/component-contract/core-elements.ts), and [internal hosts](../../src/component-contract/internal-hosts.ts). `Pilot:...` means the exact card in the retained report above. A pilot host-visibility row does not stand in for an assertion on its rendered inner control.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| CC-01-app-pilot-l | nodel-app | node-list shell | initialized | pilot L, `/nodes.html#Locals` | verified | Pilot:DA-PILOT-NODE-LIST — `data-nodel-app=true`. |
| CC-01-app-pilot-f | nodel-app | node-list shell | initialized | pilot F, `/nodes.html#Locals` | verified | Pilot:DA-PILOT-NODE-LIST — `data-nodel-app=true`. |
| CC-01-title-wrap | nodel-app | shell/title | long title | M, authored app | missing | Assert width, wrap and accessible title at narrow width. |
| CC-02-toolbar | nodel-toolbar | Controls group menu item | keyboard focus after End | L, catalogue desktop shell | covered | [catalogue-navigation:27–33](../../e2e/catalogue-navigation.spec.ts#L27-L33) focuses KeyboardShortcuts after End. |
| CC-02-selected | nodel-toolbar | active nav treatment | selected + hover | D, core Config | missing | Current-page semantics do not verify emphasis or selected-vs-hover colors. |
| CC-03-active | nodel-page | Config leaf | active | pilot L, nested Demo route | verified | Pilot:DA-PILOT-CONFIG-BINDINGS — active/visible page. |
| CC-03-inactive | nodel-page | detail image subtree | initially inactive | L, authored inactive-media fixture | covered | [inactive-page-media:76–84](../../e2e/inactive-page-media.spec.ts#L76-L84) asserts detail media absent and only overview requested. |
| CC-04-row | nodel-row | direct row in viewport page | height allocated | L at 480×480, viewport fixture | covered | [viewport-page-layout:119–141](../../e2e/viewport-page-layout.spec.ts#L119-L141) asserts row/first column heights agree within 1px with no structural fill. |
| CC-04-column | nodel-column | responsive order | compact viewport layout | M, RowsColumns | covered | [control-layout-parity:235–242](../../e2e/control-layout-parity.spec.ts#L235-L242) asserts CSS order 2/1 while DOM order is Primary/Supporting. |
| CC-04-column-breakpoint | nodel-column | span and order | just above declared breakpoint | D, authored sidebar row | missing | Need paired threshold geometry, not a general mobile/desktop comparison. |
| CC-05-flow | nodel-footer | normal-flow footer | visible | L, Footer catalogue | covered | [page-primitives:35–39](../../e2e/page-primitives.spec.ts#L35-L39) asserts content and `data-fixed=false`. |
| CC-05-fixed | nodel-footer | fixed footer | present | L, inserted Footer fixture | covered | [page-primitives:54–99](../../e2e/page-primitives.spec.ts#L54-L99) asserts fixed/wrapping shell and measured padding reserve. |
| CC-05-safe-area | nodel-footer | fixed footer | with nonzero safe-area insets | mobile notched device, landscape | missing | CSS rule presence is not device inset verification. |
| CC-06-grid | nodel-control-grid | direct 2-column fill | resting | L, 480×480 viewport fixture | covered | [viewport-page-layout:70–100](../../e2e/viewport-page-layout.spec.ts#L70-L100) asserts six uniform heights and three rows. |
| CC-06-spacer | nodel-control-space | empty span | resting | M, nested control grid | missing | Verify occupied slot/span and no accessibility-tree stop. |
| CC-07-group | nodel-group | direct fill group | resting | L, standalone 480px viewport page | covered | [viewport-page-layout:103–116](../../e2e/viewport-page-layout.spec.ts#L103-L116) asserts page 480px and group height >400px. |
| CC-07-label | nodel-group | labelled nested surface | long label | D, nested authored group | missing | Check truncation, ownership of surface and label contrast. |
| CC-08-template-generated | nodel-template | generated action button | activated | L, interactive catalogue | covered | [catalogue-runtime:138–141](../../e2e/catalogue-runtime.spec.ts#L138-L141) clicks generated control and asserts `data-active=true`. |
| CC-08-template-zero | nodel-template | authored repeated layout | `repeat=0` | L, static layout without backend | missing | Verify empty output contributes no unwanted rack/spacing. |
| CC-09-auto | nodel-button | standalone auto | resting | L, density public isolation | covered | [admin-control-density:546–559](../../e2e/admin-control-density.spec.ts#L546-L559) asserts auto native control 56px. |
| CC-09-sm | nodel-button | standalone `sm` | resting | L, density public isolation | covered | Same assertion specifies `sm` 36px. |
| CC-09-md | nodel-button | standalone `md` | resting | L, density public isolation | covered | Same assertion specifies `md` 44px. |
| CC-09-lg | nodel-button | standalone `lg` | resting | L, density public isolation | covered | Same assertion specifies `lg` 56px. |
| CC-09-pressed | nodel-button | standalone Power/join | signal active | L, ActionsSignals | covered | [catalogue-runtime:154–165](../../e2e/catalogue-runtime.spec.ts#L154-L165) asserts active state and `aria-pressed=true`. |
| CC-09-select-child | nodel-button | dynamic select child HDMI 2 | open + selected + focused | L, activity-backed options | covered | [dynamic-options:130–140](../../e2e/dynamic-options.spec.ts#L130-L140) asserts real inner button focused and `role=option`, `aria-selected=true`. |
| CC-09-palette-child | nodel-button | preset palette child | selected + Tab focus | F, authored palette | missing | Verify distinct visible selection and focus on inner button. |
| CC-09-busy-focus | nodel-button | standalone solid action | busy + Tab focus | D, authored form | missing | Busy class alone does not establish focus retention, hit or contrast. |
| CC-09-pilot-l | nodel-button | Apply host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — first button host is visible. |
| CC-09-pilot-f | nodel-button | Apply host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — first button host is visible. |
| CC-10-switch | nodel-toggle | Power switch | toggled on | L, interactive catalogue | covered | [catalogue-runtime:132–136](../../e2e/catalogue-runtime.spec.ts#L132-L136) click then `data-state=on`. |
| CC-10-disabled | nodel-toggle | native switch button | disabled + hover | M, authored touch grid | missing | Verify actual target's disabled state, suppressed change and retained cue. |
| CC-10-motion | nodel-toggle | thumb | transitions off → on | L, reduced motion | missing | Compare computed transition to non-reduced counterpart. |
| CC-10-pilot-l | nodel-toggle | Power host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-10-pilot-f | nodel-toggle | Power host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-11-selected | nodel-segmented | authored selected child | selected | F, SegmentedChoices | covered | [catalogue.visual:426–442](../../e2e/catalogue.visual.spec.ts#L426-L442) requires system Highlight on active inner button. |
| CC-11-focus | nodel-segmented | Manual dynamic option | arrow-focused | L, activity-backed options | covered | [dynamic-options:141–146](../../e2e/dynamic-options.spec.ts#L141-L146) asserts keyboard focus moves to Manual. |
| CC-11-disabled | nodel-segmented | authored choice | disabled + current | F, authored form | missing | Compare selected/disabled non-color cues and Tab behavior. |
| CC-12-trigger | nodel-select | filled trigger | closed | L, density public isolation | covered | [admin-control-density:554–570](../../e2e/admin-control-density.spec.ts#L554-L570) asserts 56px min-height/height and full cell width. |
| CC-12-placement | nodel-select | automatic panel | open above | L, viewport-edge select fixture | covered | [control-layout-parity:160–205](../../e2e/control-layout-parity.spec.ts#L160-L205) asserts `data-placement=top`, panel bottom ≤ trigger top. |
| CC-12-error | nodel-select | dynamic source options | error | L, activity fixture | covered | [dynamic-options:228–231](../../e2e/dynamic-options.spec.ts#L228-L231) asserts `data-options-state=error` and `Options unavailable`. |
| CC-12-option-touch | nodel-select | option inside open listbox | selected | M, static source picker | missing | Need unobstructed hit dimensions on real option, not closed trigger. |
| CC-12-pilot-l | nodel-select | Source host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-12-pilot-f | nodel-select | Source host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-13-vertical | nodel-fader | plain fill vertical track | resting | L, synthetic fill layout | covered | [control-layout-parity:377–384](../../e2e/control-layout-parity.spec.ts#L377-L384) asserts expanded track >192px and alignment to control top/bottom. |
| CC-13-track-focus | nodel-fader | second vertical track | Tab focus | L, Faders | covered | [theme-preferences:498–504](../../e2e/theme-preferences.spec.ts#L498-L504) calls unclipped-focus assertion. |
| CC-13-nudge | nodel-fader | compound decrement | Tab focus | F, authored compound fader | missing | Need visible forced-color focus and actual nudge target test, not track focus. |
| CC-13-pilot-l | nodel-fader | Volume host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-13-pilot-f | nodel-fader | Volume host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-14-repeat | nodel-stepper | increment control | pointer held at max | M, bounded stepper | missing | Check repeat stops at bound and actual target remains accessible. |
| CC-14-pilot-l | nodel-stepper | Level host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-14-pilot-f | nodel-stepper | Level host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-15-momentary | nodel-pad | momentary Up | released, after held | M, touch grid | missing | Verify pressed cue clears and live/commit behavior on the actual sector. |
| CC-15-pilot-l | nodel-pad | Navigate host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-15-pilot-f | nodel-pad | Navigate host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-16-ring-fallback | nodel-readout | ring | rendering without masks | L, Readouts fallback fixture | covered | [catalogue.visual:382–404](../../e2e/catalogue.visual.spec.ts#L382-L404) asserts value/ring visibility and fallback bounds. |
| CC-16-warning | nodel-readout | warning-zone value with suffix | threshold crossed | D, process group | missing | Check visible non-color cue and value/suffix wrapping. |
| CC-17-readonly | nodel-palette | custom HSL field | updated, readonly | L, live palette fixture | covered | [control-layout-parity:121–145](../../e2e/control-layout-parity.spec.ts#L121-L145) asserts `readonly` and rendered `hsl(0, 100%, 50%)`. |
| CC-17-native | nodel-palette | native color input | open picker | mobile OS picker | missing | Desktop host visibility cannot verify picker/commit on device. |
| CC-17-pilot-l | nodel-palette | Colour host | initial visible | pilot L, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-17-pilot-f | nodel-palette | Colour host | initial visible | pilot F, authored touch panel | verified | Pilot:DA-PILOT-TOUCH-AUTHORED — host visibility only. |
| CC-18-visual | nodel-shortcut | app shortcut declaration | registered | L, authored app | not-applicable | Nonvisual; [shortcut:187–202](../../e2e/shortcut.spec.ts#L187-L202) asserts zero-size box, no role, no tab stop or exposed text. |
| CC-18-trigger | nodel-shortcut | app-global F2 declaration | chord triggered | L, authored shortcut fixture | covered | [shortcut:34–37](../../e2e/shortcut.spec.ts#L34-L37) asserts exactly one mocked `RunF2` action on F2; behavior only. |
| CC-19-peak | nodel-meter | VU curve meter | held peak | F, authored meter | missing | Verify meaningful actual peak mark when color is overridden. |
| CC-20-cover-circle | nodel-image | circle cover | loaded configuration | L, Images shape/fit fixture | covered | [catalogue-runtime:25–32](../../e2e/catalogue-runtime.spec.ts#L25-L32) asserts `data-fit=cover`, `data-shape=circle`; not crop contrast. |
| CC-20-inactive | nodel-image | hidden detail image | source changes while inactive | L, authored inactive-media | covered | [inactive-page-media:94–106](../../e2e/inactive-page-media.spec.ts#L94-L106) asserts no request or native element before activation and new src after. |
| CC-20-fallback | nodel-image | unavailable authored media | fallback visible | D, card with background image | missing | Measure fallback cue, label and text contrast on backdrop. |
| CC-21-mdi | nodel-icon | semantic MDI | static ready | L, Icons | covered | [catalogue-runtime:20–23](../../e2e/catalogue-runtime.spec.ts#L20-L23) asserts `mdi:lightbulb` ready. |
| CC-21-fallback | nodel-icon | missing icon | fallback | L, standalone icon probe | covered | [catalogue-runtime:65–80](../../e2e/catalogue-runtime.spec.ts#L65-L80) asserts fallback state and `Unavailable icon` label. |
| CC-21-tone-forced | nodel-icon | danger role | active | F, standalone inside text | missing | Verify resulting glyph contrast; `data-tone` is not a rendered contrast check. |
| CC-22-static | nodel-link | fragment anchor | focused then activated | L, Links | covered | [links:9–24](../../e2e/links.spec.ts#L9-L24) asserts `#Text` href, focus, and activates Text page. |
| CC-22-visited | nodel-link | inline link in paragraph | visited | D, authored content card | missing | Verify understandable link affordance without relying on reading private visited color via script. |
| CC-23-symbol | nodel-qrcode | fixed black/white SVG | displayed | F, first QR example | excepted | [DESIGN §10–11](../../DESIGN.md#10-component-specific-rules) retains symbol colors; [catalogue.visual:449–453](../../e2e/catalogue.visual.spec.ts#L449-L453) asserts white rect / black path. Not an allowlist for surrounding UI. |
| CC-23-square | nodel-qrcode | first static QR | displayed | M, QRCodes | covered | [catalogue.visual:237–259](../../e2e/catalogue.visual.spec.ts#L237-L259) asserts SVG square/nonzero and frame contained in viewport. |
| CC-23-label | nodel-qrcode | signal QR | changed value | F, authored content | missing | Symbol exception does not cover label or measured quiet-zone margin. |
| CC-24-partial | nodel-status-indicator | partial-off | `Some off` | L, status indicator fixture | covered | [control-layout-parity:151–155](../../e2e/control-layout-parity.spec.ts#L151-L155) asserts state, info tone and visible-text content. |
| CC-24-unknown | nodel-status-indicator | unknown value | missing signal | F, authored status group | missing | Verify non-color state cue on real mark and label. |
| CC-25-success | nodel-status | network status block | warning to success | L, interactive catalogue | covered | [catalogue-runtime:145–148](../../e2e/catalogue-runtime.spec.ts#L145-L148) checks state becomes success and text `Network ready`. |
| CC-25-inline | nodel-status | inline error message | error | D, nested group | missing | Check actual icon/text contrast and wrapping. |
| CC-26-closed-preview | nodel-collapse | host log preview | closed, new event | L at 375×800, Diagnostics | covered | [host-log-collapse-preview:11–21](../../e2e/host-log-collapse-preview.spec.ts#L11-L21) asserts closed with visible literal latest text. |
| CC-26-focus | nodel-collapse | first gallery summary | Tab focus | L, ordinary contrast | covered | [theme-preferences:506–512](../../e2e/theme-preferences.spec.ts#L506-L512) calls visible/unclipped focus helper. |
| CC-26-motion | nodel-collapse | disclosure icon | opening | L, reduced motion | missing | Check computed motion against normal preference. |
| CC-27-text | nodel-text | muted signal value | long updated value | D, nested text card | missing | Verify token-backed color and no overflow after update. |
| CC-28-title | nodel-title | level 3 | long title | macOS, system font | missing | Verify heading semantics, size/line-height and wrapping in production font. |
| CC-29-md | nodel-markdown | signal content | rendered | L, Markdown example | covered | [page-primitives:12–15](../../e2e/page-primitives.spec.ts#L12-L15) asserts heading text and two list items. |
| CC-29-code | nodel-markdown | long code block | rendered | D, authored over textured background | missing | Measure local scrolling and code contrast, separate from semantic HTML. |
| CC-30-clock | nodel-clock | memory datetime | rendered | L, Clock example | covered | [page-primitives:20–22](../../e2e/page-primitives.spec.ts#L20-L22) asserts semantic `time` datetime exactly. |
| CC-30-locale | nodel-clock | verbose localized date | narrow layout | M, authored control row | missing | Verify no clipping for localized text. |
| CC-31-switch | nodel-theme-toggle | shell theme switch | switching theme | L, reduced motion | missing | Need computed thumb transition; toggling theme is not motion evidence. |
| CC-32-identicon | nodel-host-icon | linked identicon | focused | F, authored host link | missing | Need visible focus on actual link and correct accessible name. |
| CC-33-description | nodel-description | description toggle | Tab focus | F, populated core node | missing | Verify real target outline, separately from collapse summary styles. |
| CC-34-local-l | nodel-node-list | local collection | populated | pilot L, `/nodes.html#Locals` | verified | Pilot:DA-PILOT-NODE-LIST — local list visible and exactly two direct row anchors. |
| CC-34-local-f | nodel-node-list | local collection | populated | pilot F, `/nodes.html#Locals` | verified | Pilot:DA-PILOT-NODE-LIST — local list visible and exactly two direct row anchors. |
| CC-34-network | nodel-node-list | network collection | one unreachable | M, network tab | covered | [node-list.visual:245–250](../../e2e/node-list.visual.spec.ts#L245-L250) asserts one unreachable row in responsive fixture. |
| CC-34-selected | nodel-node-list | reachable local row | current + Tab focus | F, local collection | missing | Existing grouped focus test does not establish current-row cue. |
| CC-35-lookup | nodel-add-node | autocomplete | suggestions open | L, node creation | covered | [add-node.visual:39–47](../../e2e/add-node.visual.spec.ts#L39-L47) asserts Recipes and Existing Nodes groups and stable panel height. |
| CC-35-warning | nodel-add-node | partial duplicate warning | failed copy | D, duplicate node | covered | [add-node.visual:96–105](../../e2e/add-node.visual.spec.ts#L96-L105) asserts visible archive/HTTP error cue. |
| CC-35-recovery | nodel-add-node | name field | invalid + focused | F, open creation form | missing | Assert error message and input indicator together, not a duplicate-copy warning. |
| CC-36-menu | nodel-node-menu | drawer Close | keyboard focus on open | L, core node page | covered | [modal-focus:37–44](../../e2e/modal-focus.spec.ts#L37-L44) asserts Close focus and background inert. |
| CC-36-menu-f | nodel-node-menu | drawer Close | Tab focus | F, core node page | missing | Focus placement alone not a visible forced-color ring assertion. |
| CC-37-diagnostics | nodel-diagnostics | inline metrics | empty | D, Diagnostics view | missing | Verify empty-state instructional hierarchy and contrast. |
| CC-37-charts | nodel-diagnostic-charts | timeseries chart | populated | F, Diagnostics view | missing | Verify series distinguishability without only relying on color. |
| CC-38-preview | nodel-host-log | latest line | closed preview | L at 375×800, Diagnostics | covered | [host-log-collapse-preview:11–21](../../e2e/host-log-collapse-preview.spec.ts#L11-L21) asserts latest preview text, no injected image. |
| CC-38-open | nodel-host-log | output line | disclosure expanded | L at 375×800, Diagnostics | covered | [host-log-collapse-preview:21–25](../../e2e/host-log-collapse-preview.spec.ts#L21-L25) asserts latest rendered log line. |
| CC-39-toolkit | nodel-toolkit | reference | loading | D, toolkit route | missing | Route shell readiness is not a reference-content loading assertion. |
| CC-40-console | nodel-console | native command input | ready | L, live authored compact admin | covered | [admin-control-density:166–203](../../e2e/admin-control-density.spec.ts#L166-L203) applies visible command and 36px control assertion in compact pass. |
| CC-40-log | nodel-log | Hold toggle | Space toggled | L, live authored touch admin | covered | [admin-control-density:204–220](../../e2e/admin-control-density.spec.ts#L204-L220) checks reversible native checked state, 56px label height, 16px glyph. |
| CC-40-empty | nodel-log | live stream | empty | D, core Activity | missing | Check empty-state text and visual hierarchy with filters in view. |
| CC-41-busy | nodel-actsig | Configure form | in flight, changes compact to touch | L, live authored admin | covered | [admin-control-density:638–649](../../e2e/admin-control-density.spec.ts#L638-L649) asserts busy lifecycle, same form, preserved draft and exactly one request. |
| CC-41-copy | nodel-actsig | Copy | enabled at rest | L, populated signal disclosure | missing | Verify actual opacity-compounded icon contrast and target geometry. |
| CC-42-narrow-list | nodel-params | nullable object array entry | value enabled/editing | L, live touch 320×800 | covered | [admin-control-density:299–302,309–368](../../e2e/admin-control-density.spec.ts#L299-L368) measures Endpoints card containment and 56px visible controls. |
| CC-42-focus | nodel-params | text schema field | focused draft | L, live admin switched to touch | covered | [admin-control-density:487–497](../../e2e/admin-control-density.spec.ts#L487-L497) asserts draft/focus/input identity retained. |
| CC-42-validation | nodel-params | enum select | naturally invalid + focused | D, compact Config params | missing | Injected disabled/invalid text field height does not test this validation cue. |
| CC-43-loaded-l | nodel-bindings | saved action/event list | ready | pilot L, Config | verified | Pilot:DA-PILOT-CONFIG-BINDINGS — two rows; not each row's saved value. |
| CC-43-loaded-f | nodel-bindings | saved action/event list | ready | pilot F, Config | verified | Pilot:DA-PILOT-CONFIG-BINDINGS — two rows; not each row's saved value. |
| CC-43-filter | nodel-bindings | workbench row selection | query prunes selection | L, populated workbench | covered | [bindings-workbench:105–116](../../e2e/bindings-workbench.spec.ts#L105-L116) asserts expected filtered row and checked selection count. |
| CC-43-invalid | nodel-bindings | target field and error | invalid | L at 1068×700, nested authored admin page | covered | [authored-administration-contract:219–230](../../e2e/authored-administration-contract.spec.ts#L219-L230) asserts invalid state, visible error and error below input. |
| CC-43-dirty-touch | nodel-bindings | dirty unsaved toolbar | edits present | M, touch override at stacked breakpoint | missing | Need state/density-specific layout and contrast, not desktop row count. |
| CC-44-compact | nodel-editor | script file picker | ready | L, `script.py` compact editor | covered | [editor-refinements:155–191](../../e2e/editor-refinements.spec.ts#L155-L191) includes picker in individually measured 36px toolbar checks. |
| CC-44-retry | nodel-editor | import Retry | error visible | L, touch editor | covered | [editor-refinements:274–298](../../e2e/editor-refinements.spec.ts#L274-L298) asserts visible Retry with 56px height after touch override. |
| CC-44-failure-focus | nodel-editor | import Retry | real Tab focus | F, failed import | missing | Require outline/contrast on Retry in actual forced colors. |
| CC-45-toast | nodel-toast-host | persistent success toast | visible | L, public event overlay | covered | [catalogue.visual:287–296](../../e2e/catalogue.visual.spec.ts#L287-L296) asserts toast visible after event; no timeout/dismiss pass. |
| CC-45-timeout | nodel-toast-host | nonpersistent warning | timed out | M, authored app overlay | missing | Need timeout cleanup and adjacent control focus evidence. |
| CC-46-warning | nodel-confirm-host | standard warning dialog | cancel initially focused | L, standard confirmation fixture | covered | [modal-focus:4–25](../../e2e/modal-focus.spec.ts#L4-L25) asserts visible dialog, Cancel focus, ≥44px buttons and cancellation resolves false. |
| CC-46-code-zoom | nodel-confirm-host | code keypad | input error | browser 400% zoom | missing | Need reachable keypad, error text and scroll geometry at actual zoom. |
| CC-47-offline | nodel-connectivity-host | blocking modal | offline | L, custom authored page | covered | [connectivity:34–46](../../e2e/connectivity.spec.ts#L34-L46) asserts Offline/Retrying, focused alertdialog, inert background. |
| CC-47-recovery | nodel-connectivity-host | blocking modal | recovered | L, custom authored page | covered | [connectivity:48–57](../../e2e/connectivity.spec.ts#L48-L57) asserts hidden modal, re-enabled content and preserved value/focus. |
| CC-47-forced | nodel-connectivity-host | nonblocking alert | offline/retrying | F, core Activity overlay | missing | Need actual backdrop/foreground treatment and clipping in forced colors. |

## Core documents

The five stable document names come from the [release contract](../../scripts/release-contract.mjs#L32), not from counting only the four Vite HTML inputs. `index.htm` is the separately published landing document.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| RT-01-index-http | index.htm | stable entry document | HTTP load | isolated deployment smoke | covered | [deployment-smoke:2–22](../../e2e/deployment/deployment-smoke.spec.ts#L2-L22) asserts the exact page returns 200 and no dev paths in HTML; no deployment run inferred. |
| RT-01-index-visual | index.htm | landing flow | initial redirect/handoff | M, installed site | missing | Need navigation/visual result distinct from HTTP response. |
| RT-01-nodes | nodes.html | Locals route | populated | pilot L, local REST fixture | verified | Pilot:DA-PILOT-NODE-LIST — route yields visible list and two rows. |
| RT-01-nodel | nodel.html | nested Demo Config | active | pilot L, Config | verified | Pilot:DA-PILOT-CONFIG-BINDINGS — exact Config leaf visible with two bindings. |
| RT-01-nodel-dark | nodel.html | nested Demo Config | active, stacked touch density | D at 320px, core navigation | missing | Need coordinated route, density and narrow-width result on the frozen build. |
| RT-01-toolkit | toolkit.html | core offline overlay | offline | L, root Toolkit | covered | [connectivity:172–185](../../e2e/connectivity.spec.ts#L172-L185) includes exact `/toolkit.html` and requires a non-inert app with visible alert. |
| RT-01-components | components.html | default Quickstart | initial active | L, root Catalogue | covered | [catalogue-navigation:11–16](../../e2e/catalogue-navigation.spec.ts#L11-L16) asserts exact active Quickstart leaf. |

## Catalogue leaves

The 39 leaf pages are the [catalogue's](../../components.html) `h1.nodel-catalogue-title` titles, not every `<section>` example/related block, nor the four navigation group containers. **Nav loop** means the exact [case list and assertions](../../e2e/catalogue-navigation.spec.ts#L3-L23): load `/components.html#<route>`, require exactly one active matching leaf and exactly one `aria-current="page"` nav entry, with an L-only skip guard. Each row corresponds to one loop input, not visual verification of its gallery. The extra gaps below demonstrate the separate presentation axis.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| CAT-01-quickstart | Quickstart | Quickstart | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-app | App | App | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-toolbar | Toolbar | Toolbar | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-pages | Pages | Pages | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-footer | Footer | Footer | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-theme-toggle | Theme Toggle | ThemeToggle | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-rows-columns | Rows & Columns | RowsColumns | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-control-grid | Control Grid & Spacer | ControlGridSpacer | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-groups | Groups | Groups | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-collapse | Collapse | Collapse | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-templates | Templates | Templates | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-buttons | Buttons | Buttons | active/current | L, direct hash | covered | Nav loop. |
| CAT-01-buttons-review | Buttons | tone comparison gallery | resting | D, visual hierarchy review | missing | No review of emphasis and harmony established by navigation or isolated contrast minima. |
| CAT-02-toggles | Toggles | Toggles | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-segmented | Segmented Choices | SegmentedChoices | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-select | Select | Select | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-faders | Faders | Faders | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-steppers | Steppers | Steppers | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-pads | Directional Pads | DirectionalPads | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-palette | Palette | Palette | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-shortcuts | Keyboard Shortcuts | KeyboardShortcuts | active/current | L, direct hash | covered | Nav loop. |
| CAT-02-stepper-review | Steppers | bounded precision gallery | long localized value | M, reflow | missing | Need actual output/control geometry. |
| CAT-03-titles | Titles | Titles | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-text | Text | Text | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-markdown | Markdown | Markdown | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-images | Images | Images | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-icons | Icons | Icons | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-qr | QR Codes | QRCodes | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-readouts | Readouts | Readouts | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-meters | Meters | Meters | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-indicators | Status Indicators | StatusIndicators | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-status | Status Blocks | StatusBlocks | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-clock | Clock | Clock | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-host-icon | Host Icon | HostIcon | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-links | Links | Links | active/current | L, direct hash | covered | Nav loop. |
| CAT-03-meter-review | Meters | display curve gallery | populated | F, visual mark comparison | missing | Need actual mark/peak contrast, not active page alone. |
| CAT-04-sizing | Page Sizing | PageSizing | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-actions | Actions & Signals | ActionsSignals | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-visibility | Visibility | Visibility | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-options | Dynamic Options | DynamicOptions | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-appearance | Appearance | Appearance | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-confirmations | Confirmations | Confirmations | active/current | L, direct hash | covered | Nav loop. |
| CAT-04-appearance-review | Appearance | native control composition | error + focus | D, page with author overrides | missing | Need actual error/focus layering despite override. |

## Authored HTML fixtures

All six checked-in `e2e/fixtures/*.html` specimens are in scope; in-memory specimens in e2e files do not count as additional HTML fixture files. The live admin fixture has five hosts. The sixth density host, editor, uses its separate [editor fixture](../../e2e/editor-refinements.spec.ts#L147-L214); its omission from the live fixture is not six-host coverage.

| ID | Item | Variant / role | State | Context | Status | Assertion or gap |
| --- | --- | --- | --- | --- | --- | --- |
| NB-01-root-button | no-build-authored-page.html | labelled button | initial parsed | L, root authored URL | covered | [authored-page-contract:96–115](../../e2e/authored-page-contract.spec.ts#L96-L115) serves exact file and asserts rendered button text `Ready`. |
| NB-01-nested-select | no-build-authored-page.html | select inserted after startup | picks Beta | L, nested authored URL | covered | [authored-page-contract:96–109,131–145](../../e2e/authored-page-contract.spec.ts#L96-L145) loops nested path and changes select to `value=B`. |
| NB-01-nested-dark | no-build-authored-page.html | inserted select | open after upgrade | D, nested authored URL | missing | Loop is not a dark select rendering/geometry check. |
| NB-01-admin | no-build-administration-authored-page.html | parameter field | initialized | L at 1068×700, nested admin authored URL | covered | [authored-administration-contract:167–174](../../e2e/authored-administration-contract.spec.ts#L167-L174) asserts one stable CSS link and `Fixture value` in rendered params. |
| NB-02-initial | no-build-initial-lazy-authored-page.html | lazy core fragment link | initially parsed → ready | L, root authored URL | covered | [authored-page-contract:249–263](../../e2e/authored-page-contract.spec.ts#L249-L263) asserts correct href and one lazy chunk request. |
| NB-02-initial-nested | no-build-initial-lazy-authored-page.html | lazy core fragment link | initially parsed | L, nested authored URL | missing | Initial-lazy HTML specimen is served at root in mapped test. |
| NB-02-inserted | no-build-authored-page.html | lazy core fragment link | inserted → ready | L, root authored URL | covered | [authored-page-contract:158–175](../../e2e/authored-page-contract.spec.ts#L158-L175) checks zero lazy chunks before and one after insertion. |
| NB-03-inactive | no-build-inactive-page-media.html | detail image | initially inactive | L, root authored URL | covered | [inactive-page-media:76–84](../../e2e/inactive-page-media.spec.ts#L76-L84) requires no inactive detail image node or request. |
| NB-03-nested | no-build-inactive-page-media.html | sibling image | inactive beside selected leaf | L, authored nested page | covered | [inactive-page-media:112–122](../../e2e/inactive-page-media.spec.ts#L112-L122) asserts selected leaf image present and sibling absent. |
| NB-04-raw-console | admin-control-density-raw-hosts.html | raw Console input | resting default | L, CSS-only root fixture | covered | [admin-control-density:116–154](../../e2e/admin-control-density.spec.ts#L116-L154) includes Console input in 36px loop and asserts 14px font. |
| NB-04-raw-params | admin-control-density-raw-hosts.html | raw Params input | resting compact | L, CSS-only root fixture | covered | Same source measures compact input at 36px. |
| NB-04-raw-bindings | admin-control-density-raw-hosts.html | raw Bindings input | resting touch | L, CSS-only root fixture | covered | Same source measures touch input at 56px and 16px font. |
| NB-04-live-console | admin-control-density-live.html | Console command input | ready | L, nested fixture/default | covered | [admin-control-density:166–203](../../e2e/admin-control-density.spec.ts#L166-L203) covers visible rendered input and default 36px control-height check. |
| NB-04-live-log | admin-control-density-live.html | Log Hold label | resting touch | L, nested fixture | covered | [admin-control-density:204–211](../../e2e/admin-control-density.spec.ts#L204-L211) checks 56px label, 16px glyph and 14px font. |
| NB-04-live-actsig | admin-control-density-live.html | ActSig Override | unchecked initial compact | L, nested fixture | covered | [admin-control-density:222–237](../../e2e/admin-control-density.spec.ts#L222-L237) asserts 36px label, 16px glyph and Emit disabled before pressing Space. |
| NB-04-live-params | admin-control-density-live.html | Params range field | rendered touch | L, nested fixture | covered | [admin-control-density:248–262](../../e2e/admin-control-density.spec.ts#L248-L262) asserts range visible and 56px tall in touch pass. |
| NB-04-live-bindings | admin-control-density-live.html | Bindings row node field | saved/resting touch | L, nested fixture | covered | [admin-control-density:451–466](../../e2e/admin-control-density.spec.ts#L451-L466) checks 60px trailing padding and embedded link sizes relative to field. |
| NB-04-live-forced | admin-control-density-live.html | Params text field | invalid + Tab focus | F, nested fixture touch | missing | Need visible error and focus indicator on this actual target, not only 56px geometry. |

## Validation and limits

Validation is read-only: `node scripts/design-audit/validate-coverage-register.mjs --retained-pilot` checks unique IDs and tuples, the 79 legacy ancestry prefixes, exact source inventories, assertion link destinations, and the retained report's project/result/card/attachment metadata. Without `--retained-pilot` it checks only the checkout data, so a clean checkout need not have ignored build evidence. It does not run or infer browser results. Case counts are counts of scoped rows, not distinct tests or a compliance percentage.

**Reconciled inventory:** 326 cases — 176 covered, 23 verified, 125 missing, 1 excepted, 1 not applicable. The source inventory contains 8 ordered stylesheet modules, 43 Tailwind aliases/stacks (26 color, 4 radius, 6 shadow, 3 typography, 4 opacity), 14 stable semantic classes plus scoped variants/hooks, 51 component contracts, 5 stable routes, 39 catalogue leaves and 6 checked-in HTML fixtures. The 23 verified rows break down narrowly scoped assertions from the three app fixtures; they are not 23 distinct browser tests. Synthetic mechanics remain documented separately above.

Evidence method: parent Verify on `home-nodel-source-nodel-webui-v2` at `2026-12-03T00:00:33Z` reported metadata matches for `e2e/admin-control-density.spec.ts`, `src/styles.css`, and `playwright.config.ts` then. A later local coverage check saw `2026-12-03T01:31:30Z` and the same match statuses. Assertions, actual project guards and inventory were checked against exact files; new audit files and retained attachments were read directly, not inferred from either graph generation. Graph metadata is best effort, not proof of assertion coverage.

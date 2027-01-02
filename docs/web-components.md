# Web Components Guidance

## Naming

Use the `nodel-` prefix for all UI custom elements.

## Component Model

Components should be small and declarative. Prefer simple attributes over large imperative APIs.

## Markup Defaults

Core page markup should stay as uncluttered as possible.

Prefer safe defaults over explicit attributes. Only specify attributes that change behavior or cannot be inferred reliably. Every default should remain overrideable with an explicit attribute when a page needs it.

Examples:

- Use `<nodel-app>` when the default title and theme are acceptable.
- Use `<nodel-column>` for a full-width column because `span="12"` is the default.
- Omit `nav-id` when the title-derived hash is stable enough.
- Specify `nav-id`, `theme`, `span`, `scope`, or behavior flags only when the page needs a non-default value.

## Quickstart

The Components catalogue opens on a production-ready starter for node custom UI pages. Save the copied document as `content/index.html` to make it the node's primary UI and open it automatically. Use descriptive names such as `content/control.html` for additional custom UIs available from the node drawer. The starter uses a fixed dark theme through `nodel-app theme="dark"`; change that attribute to `light` when needed. It intentionally omits the theme toggle. Keep the stable relative `./v2/` CSS and JavaScript assets, and do not copy the catalogue-only `data-nodel-runtime="memory"` marker. The catalogue is also available from the node drawer's `Components` reference link.

## Current Elements

The development catalogue is organised by authoring destination: Quickstart, App & Layout, Controls, Display & Content, and Guides. Each component page owns its component reference and keeps copyable markup free of catalogue wrappers or runtime metadata. Guides explain shared behaviour such as sizing, visibility, actions, dynamic options, appearance, and confirmations and link to the relevant component pages without duplicating references. Responsive spans stay with Rows & Columns, responsive control-grid counts stay with Control Grid & Spacer, and backgrounds stay with App. This catalogue is development-only and uses clean title-derived routes without legacy aliases.

The component set has two authoring audiences plus an internal implementation audience. Custom UI components are public authoring primitives intended for node-specific pages and are eagerly registered by the stable runtime. Core Nodel components implement the standard host and node administration pages. They are documented here because they share the same runtime and may be useful when replacing a core page, but they are intentionally not part of the visual component catalogue except for `nodel-link`, whose safe authored-link behavior is demonstrated there. Internal components are app-created infrastructure and are not author-instantiated. The stable runtime automatically loads documented core components found in initial markup or inserted later; ordinary authored pages do not need import calls. Advanced module code may import `loadNodelComponent` from `v2/nodel-webui.js` when it must await a core definition before creating the element.

`components.html` is a self-contained demonstration catalogue. Its page loader installs an internal in-memory runtime that seeds the signal examples and handles catalogue actions as closed-loop state changes, so the page remains useful without a running node and does not report missing action or event errors. The copied component markup remains ordinary `action`, `signal`, `signals`, `join`, and `options-signal` markup. When that markup is used on a node-specific page, it uses the normal current-node REST action and activity-signal runtime instead; the catalogue-only loader marker must not be copied to those pages.

Each catalogue component also has a collapsed reference generated from the canonical modules under `src/component-contract/`. The editor's HTML assistance and the published machine-readable contract consume the same structured data, while this document remains the canonical prose guidance for component behavior, composition, and authoring decisions.

### Machine-Readable Contract

Every development server and production package exposes `v2/nodel-components.json`. The deterministic JSON document identifies its schema and package versions, then describes element audience, registration, completion visibility, attributes, consumption modes, dynamic or initialization lifecycle, action phases, signal targets and aggregations, composition, public events, and stable authoring styles. Internal auto-created hosts remain present for tooling and review but are marked `internal`, `auto-host`, and `hidden`; they are not ordinary author-instantiated components.

The schema remains version `1`. Binding payload metadata is optional and additive: an action binding may include `payloads`, keyed by its declared phase, and a signal target may include `payload`. Rules are local evidence, not validation of a point's runtime value:

- A `number` rule references the `min` and `max` attributes, and `step` only when the runtime quantizes the value. `rangeDefaults` selects a range through an attribute and an explicit fallback. Action-only `argType` references the conversion attribute; optional `argTypes` advertises which conversions are supported. Older rules without `argTypes` retain number-only inference.
- `{ "kind": "boolean" }` declares a boolean scalar.
- `{ "kind": "scalar", "valueType": "string|number|boolean|json" }` declares an unconstrained scalar shape.
- An `argument` rule references the authored attribute and optionally its `argTypeAttribute` and raw `defaultValue`. `alternatives` supplies other reachable argument attributes/defaults (for example toggle-off); it is not a fallback order. Missing arguments are distinct from explicit empty strings, false, zero, and JSON `null`.
- A `choice` rule identifies the source and whether it is intrinsically `open`. A `children` source describes `childTag`, `valueAttribute`, then `fallbackAttributes` in order and finally trimmed text. With `textFallback: "static-unless-bound"`, a child label or descendant that can change the fallback text leaves the choice open; an explicit value still wins. `deselectAttribute` adds the empty choice where the conversion accepts it; `dynamicTarget` and `optionsAttribute` describe signal-driven options, not a static enum. `formatAttribute` describes palette colour canonicalization, and `picker` can open the preset choice when the custom picker shares its phase.
- A signal-only `default` rule wraps the corresponding `argument` or `choice` command rule to infer only its decoded scalar type; it never copies a range or choice list. `unlessPresent` suppresses that default when any listed attribute is authored. Toggle `state` uses the toggle argument rule unless one of `on-value`, `off-value`, `partial-on-value`, or `partial-off-value` is present. Plain toggles infer boolean; the exact explicitly authored pair `on-arg="On" off-arg="Off"` is the implicit string exception, and `arg-type` selects another decoded type where applicable. Segmented, select and palette value feedback uses the corresponding choice rule, whose open or dynamic options remain untyped. These defaults describe feedback only and do not alter action dispatch or payload rules.
- A `conditional` rule selects `then` or `otherwise` using `when: { attribute, values }`, with exact token matching unless `normalize: "trim-lowercase"` is declared.
- `{ "kind": "structured", "valueType": "object|array" }` declares only the outer shape. For example select/segmented options accept a list, including legacy entries with `key` and `value` fields; the mixed item forms do not justify an inferred Nodel array schema.
- `{ "kind": "none", "reason": "..." }` documents a no-argument case. An `ambiguous` rule documents why a use supplies no concrete schema. Reason `passive` is neutral when the same point has a stronger compatible use, as with `nodel-text` displaying a numeric `nodel-stepper` feedback point. Truthiness, comparisons with authored values, and heterogeneous payloads are not proof of a boolean or string schema.

Stepper `live`, `commit`, `increase` and `decrease` and fader `live`/`commit` send the current numeric value (not the nudge size). `arg-type="string"` sends text; `arg-type="json"` still parses the numeric value as a number. Fader and meter dB defaults are `-60..10`; the meter has no step. Readout numbers are unconstrained by visual bar/ring bounds, and a text readout does not get a numeric schema merely because it has a bar. A missing optional rule means no inference rule is declared, not that a binding takes no payload.

`directionalActions` gives the pad's phase mode, per-direction arguments, availability, and fallback bindings. A parsed direction-specific list replaces the shared list before phase filtering. `actionContexts` describes palette dispatch paths and defaults (swatch `select`, custom `live` or `commit`). `actionGuards` describes authored prerequisites: confirmation suppresses fader and stepper `live` actions, stepper `repeat="off"` commits without `live`, and shortcuts require a nonempty key, an exact supported `arg-type`, and valid trigger bindings. `ownedChildActions` suppresses the direct option button's `click` in segmented, select and palette; its pointer/keyboard `press` and `release` and its signal bindings remain independent.

An attribute may also declare an optional `signalReference` and its payload evidence. The common `visibility` reference accepts a signal with an optional path, plus explicit `:visibility` targets through `signal` and `signals` (including on ordinary HTML). Code confirmation instead uses a whole local alias and falls back to `ConfirmCode` only when code confirmation is active. Discovery does not infer the type of a whole signal from a nested path. The metadata describes existing behavior without installing browser bindings. Consumers should tolerate unknown additive fields and treat unknown rule kinds as untyped while still rejecting unsupported schema versions.

Read each signal binding's targets and default separately. A `join` keeps its existing default feedback target, but `join="Lock:disabled(any)"` explicitly targets the button's disabled aggregation; the action-side join is still the whole alias. An `options-signal` defaults to `options`, but an explicit `options-signal="Caption:label"` updates the label, not the option list. Likewise, an image `src` consumes a normalized path (including a numeric relative path), so it does not by itself declare a backend string type.

Completion shows recommended custom UI first; advanced core assistance remains available, while hidden internal entries are omitted from ordinary completion. Invoke assistance with `Ctrl/Cmd+Space`; standard HTML/XML completion remains available alongside it. Only curated contract style classes and tokens are suggested: arbitrary Tailwind output and internal selectors are not completion results.

The JSON contract describes supported syntax and behavior. It does not query a running node, discover action or signal names, validate authored point names, or replace this human guidance. Action and signal names continue to come from the authored XML/HTML and the target node at runtime. Consumers must reject unsupported `schemaVersion` values rather than inferring fields from a different schema, while ignoring unknown additive fields within a supported schema version.

### Custom UI Components

- `nodel-app`: top-level application shell, theme owner, and page navigation coordinator.
- `nodel-toolbar`: responsive application toolbar with generated page navigation and an actions slot.
- `nodel-page`: selectable page or nested navigation group.
- `nodel-row`: responsive 12-column page-layout row.
- `nodel-column`: responsive page-layout column.
- `nodel-footer`: semantic normal-flow or explicitly fixed page footer.
- `nodel-control-grid`: equal-cell grid for touch controls.
- `nodel-control-space`: deliberate empty cell inside a control grid.
- `nodel-group`: labelled composition group with optional card or panel surface.
- `nodel-template`: safe repeated-markup authoring helper using native HTML templates.
- `nodel-button`: touch-sized action and signal-state button.
- `nodel-shortcut`: nonvisual app-global keyboard shortcut action binding.
- `nodel-toggle`: boolean switch with full and partial feedback states.
- `nodel-segmented`: mutually exclusive horizontal or vertical button choices.
- `nodel-select`: touch-friendly picker for larger sets of choices.
- `nodel-fader`: touch-first vertical or horizontal level control.
- `nodel-meter`: read-only percent, numeric, or dB level display.
- `nodel-stepper`: precise numeric increment and decrement control.
- `nodel-pad`: directional control with click or momentary actions.
- `nodel-readout`: read-only text, numeric, status, bar, or ring value tile.
- `nodel-palette`: swatch and optional native custom-colour picker.
- `nodel-image`: standalone or inline signal-aware image.
- `nodel-icon`: standalone or inline signal-aware icon.
- `nodel-qrcode`: fixed black-on-white signal-aware QR code.
- `nodel-status-indicator`: compact signal-state indicator for control content.
- `nodel-status`: stateful equipment, area, or service status block.
- `nodel-collapse`: reusable native disclosure section.
- `nodel-title`: visible page or section heading.
- `nodel-text`: theme-aware body text and callout content.
- `nodel-markdown`: sanitized literal or signal-driven Markdown.
- `nodel-clock`: explicit signal-driven date/time display.
- `nodel-host-icon`: generated host identicon with an optional link.
- `nodel-theme-toggle`: persistent light/dark theme control for the nearest app.

### App Backgrounds

`nodel-app` owns an optional fixed backdrop for the viewport. The eight `background-*` attributes are also accepted on `nodel-page`, but are consumed by the owning app: app defaults are overridden by the active navigation group and then the active leaf page. Omitted or empty values inherit; removing an attribute restores inheritance. Use `background-pattern="none"`, `background-image="none"`, or `background-color="theme"` for explicit clears/resets.

```html
<nodel-app background-color="rgb(32, 43, 56)" background-pattern="carbon-fibre" background-pattern-strength="25">
  <nodel-page title="Home">...</nodel-page>
  <nodel-page title="Gallery" background-image="./images/gallery.jpg" background-brightness="65" background-pattern="none">
    ...
  </nodel-page>
</nodel-app>
```

The nine neutral choices are `carbon-fibre`, `checkerplate`, `brushed-metal`, `woven-fabric`, `diagonal-grain`, `dotted-grid`, `hexagonal-mesh`, `ripples`, and `concentric-waves`; `none` disables a pattern. The defaults are `theme`, `none`, `none`, `25`, `100`, `100`, `cover`, and `center` for colour, image, pattern, strength, brightness, scale, fit, and position. Strength, brightness, and scale are independent numeric percentages clamped to `0..100`, `0..200` (`100` unchanged), and `25..400` (`100` designed tile size). Fit is `cover`, `contain`, or repeating `tile`; position accepts standard keywords or two percentages such as `50% 30%`.

Colours accept opaque `rgb(...)` channels in comma- or space-separated form, `#RGB`, `#RRGGBB`, or `theme`. Image paths and URLs are validated with the shared safe image policy and resolved against the authored document base URI, so a nested no-build page can use `./images/gallery.jpg`; arbitrary CSS expressions, gradients, alpha colours, unsafe schemes, and credentials are rejected. Transparent image pixels, contain margins, loading, and failures reveal the configured colour underneath.

The `theme` colour (an explicit reset, or the default when other background attributes enable the backdrop) still uses `rgb(var(--nodel-bg))` at the owning `nodel-app`, normally `#fafafa` in light mode and `#171717` in dark mode. Stylesheet and inline `--nodel-bg` values on the app or its ancestors follow the live CSS cascade; a value on the app wins over inheritance from `body` or `:root`. A `--nodel-bg` declaration on the page itself does not change the app-owned backdrop. The ordinary document body is separate: it uses the complete-colour `--nodel-body-background` token, which defaults to the root theme colour in light mode and `#090909` in dark mode. A value declared on `body` wins over one inherited from `:root`, but this token does not replace the app's `theme` mapping. Use an explicit `background-color` value to override that mapping for an app or page.

The backdrop remains fixed while page content scrolls. Brightness applies only to the colour/image layer; texture strength and scale remain independent, and foreground colours, controls, and surfaces are never filtered. Authors must check contrast themselves. With no effective customization, the ordinary body canvas shows through; forced-colours mode removes decorative layers in favour of system Canvas. The catalogue Backgrounds example uses `nodel-palette` and `nodel-select` with the existing in-memory runtime to drive a contained preview and generated markup. Copied markup contains only attributes and needs neither those demo bindings nor a runtime script.

### Core Nodel Components

- `nodel-description`: current-node description rendered from Markdown.
- `nodel-node-list`: local or network-wide node list.
- `nodel-add-node`: node creation, recipe selection, and duplication flow.
- `nodel-node-menu`: current-node navigation and management drawer.
- `nodel-diagnostics`: host diagnostics table.
- `nodel-host-log`: host/server log viewer.
- `nodel-diagnostic-charts`: host diagnostic measurement charts.
- `nodel-toolkit`: host scripting toolkit reference.
- `nodel-console`: current-node console history and command prompt.
- `nodel-log`: current-node action and signal activity stream.
- `nodel-actsig`: schema-driven current-node actions and signals interface.
- `nodel-params`: schema-driven current-node parameter editor.
- `nodel-bindings`: current-node remote binding workbench.
- `nodel-editor`: current-node file and recipe editor.
- `nodel-topology`: thin read-only topology adapter used by the `nodes.html` Topology page. The host page lifecycle owns activation, suspension, and discovery; its map-specific internal stylesheet and map runtime load only on activation.
- `nodel-toast-host`: app-level notification host, created automatically by `nodel-app`.
- `nodel-confirm-host`: app-level confirmation dialog host, created automatically by `nodel-app`.
- `nodel-connectivity-host`: app-level host-connectivity presentation, created automatically by `nodel-app`.
- `nodel-link`: safe static, node-discovered, or event-binding-derived link.

### Admin Control Density

The six eligible hosts are `nodel-console`, `nodel-actsig`, `nodel-log`, `nodel-params`, `nodel-bindings`, and `nodel-editor`. Each defaults to compact 36px controls. Add `class="nodel-controls-compact"` to explicitly select that same 36px size, or `class="nodel-controls-touch"` for 56px controls. Put the class on each supported component host; classes on arbitrary wrappers do not change nested component controls. If both classes are present, touch sizing wins. Prefer specifying only one class. There is no density attribute, persistence, or automatic device/viewport switching.

### Host Topology Page

The core `nodes.html` navigation is **Locals → Network → Topology → Diagnostics**, with Locals still selected by default. `/nodes.html#Topology` selects the integrated read-only map. `nodel-page` supplies the navigation title and hash, so the topology page does not need an extra visible heading. `nodel-topology` is a core lazy component, but its small adapter is not the map itself: map markup, its internal map-specific stylesheet, and renderer/session modules are loaded only when the page is active, owned, and online. No map work starts merely because the hidden element was found in initial markup.

The host map performs progressive, zero-wait local discovery from real Nodel data. It has no synthetic/demo graph or fixture query parameter. Switching to another page pauses the session, discovery, drawing, and input without discarding the in-document view; returning resumes pending/due work and does not force a full rescan just because the page changed. The map is read-only with respect to Nodel configuration; layout edits are local browser state.

Browser-local hosted state is keyed to the pathname `/nodes.html`, not the navigation hash or Network filter. It is isolated from standalone experiment storage: there is no automatic read, copy, alias, migration, or rollout implied. For intentional transfer, use **More → Import / export layout**. Area-free layouts use portable format v2; layouts containing areas require a v3-aware client. Import is an explicit reviewed merge with confirmation and backup safeguards, not a discovery source.

```html
<!-- Compact administration controls by default -->
<nodel-params></nodel-params>

<!-- Explicit compact sizing (36px) -->
<nodel-params class="nodel-controls-compact"></nodel-params>

<!-- Larger controls for touch use (56px) -->
<nodel-params class="nodel-controls-touch"></nodel-params>
```

Inside the five administration hosts, density applies to eligible single-line inputs, closed selects, and buttons, including schema-generated and later-created controls. Multiline and JSON textareas retain their editing minimums, checkboxes keep their glyph size with a larger hit area, and range/native picker controls retain browser affordances. Inside `nodel-editor`, density applies only to its owned toolbar controls, Upload label, new-file path/Create/Cancel controls, and failed-import Retry action. The visually hidden native file input remains hidden and functional. CodeMirror editing content, font and line height, search/replace panels, and other editor internals are excluded; toggling density does not resize them. This host styling does not change headings, output typography, unrelated public controls, or public `nodel-button`/`nodel-select` sizing.

## V1 Migration

V2 keeps the legacy V1 loader available for pages that have not migrated. New and migrated pages should use the explicit V2 components and attributes below rather than relying on V1 XML/XSL inference or magic aliases.

| V1 | V2 |
| --- | --- |
| `showevent` + `showeventarg` | `visibility="Signal.path"` |
| `showvalue` | `visible-value` / `visible-values` |
| `confirm="code"` | `confirm-mode="code"` with optional `confirm-code-signal` |
| `<link url>` | `<nodel-link href>` |
| `<link node>` | `<nodel-link node>` |
| Parent status event link | `<nodel-link event-binding>` |
| `<page action>` | `nodel-page action` / `actions` |
| `<status page>` | Composed `<nodel-link href="#PageId">` |
| `<footer>` | `nodel-footer`, with `fixed` only when required |
| `<panel event>` | `nodel-markdown signal` |
| Magic `Title` | `nodel-app signal` / `signals` |
| Magic `Clock` | `nodel-clock signal` |
| `range type="mute"` | Compose `nodel-fader` and `nodel-toggle` |
| Bootstrap push/pull | Responsive `order`, `sm-order`, `md-order`, `lg-order`, `xl-order`, or `2xl-order`, or redesign source order |

Exact visibility values are trimmed when authored and matched case-sensitively. Use semicolon-separated `visible-values`, such as `visible-values="Presentation; Preview"`. Code confirmation is client-side operator protection and is not an authorization boundary.

### Intentional Differences

| V1 behavior | V2 direction |
| --- | --- |
| Node search inside the node drawer | Use the dedicated Network page. `nodel-link` uses a prefiltered Network-page fallback when direct node discovery is unavailable. |
| Integrated range mute | Compose a fader with a toggle or button so level and mute remain explicit controls. |
| Arbitrary Font Awesome or Glyphicon class names | Use `nodel-icon` with the catalogue installed in `v2/nodel-icons.json`; preserved Nodel aliases remain valid authored values. |
| Smart-panel detection, forced zoom, and touch workarounds | Retired. V2 uses responsive layout, viewport metadata, touch-sized controls, and current browser capabilities. |
| Native V1 XML/XSL rendering in V2 | Keep unmigrated pages on the existing legacy-loader compatibility path. |
| Automatic `pages/@css` and `pages/@js` loading | Use standard HTML `<link>` and `<script>` resources in authored pages. |
| Blocking offline UI on core pages | Authored pages default to a blocking modal; core administration pages explicitly use the non-layout-shifting overlay. |

Migration is additive: the V2 work does not remove the legacy V1 path.

## Shared Styling Classes

Tailwind utilities are preferred for local component layout, spacing, sizing, typography, responsive behavior, and simple color styling. Use named Nodel token utilities such as `text-nodel-muted`, `text-nodel-fg`, `bg-nodel-surface`, `border-nodel-border`, `ring-nodel-accent`, `rounded-control`, `rounded-card`, and `rounded-panel` instead of repeated arbitrary utilities such as `text-[rgb(var(--nodel-muted))]`.

Use the shared semantic classes from `src/styles.css` for repeated controls, surfaces, state variants, and stable page-authoring primitives. These classes are included in the built `v2/nodel-webui.css`, so they are safer for user-authored pages than relying on arbitrary Tailwind utility classes that may not be present in the production build.

- `.nodel-button` for ordinary touchable buttons and button-like labels or links.
- `.nodel-button-primary` for primary actions such as save, create, or submit.
- `.nodel-button-success` for positive or completed actions.
- `.nodel-button-info` for informational actions.
- `.nodel-button-warning` for cautionary actions.
- `.nodel-button-danger` for destructive actions such as delete.
- `.nodel-button-soft` for alpha-background semantic buttons.
- `.nodel-button-outline` for semantic buttons with a thicker border and low-alpha background.
- `.nodel-button-ghost` for low-emphasis actions such as “more” or inactive navigation.
- `.nodel-button-link` for link-styled button actions.
- `.nodel-button-compact` for 36px smaller buttons inside dense toolbars.
- `.nodel-field` for text inputs, search inputs, and selects.
- `.nodel-field-compact` for smaller select/input controls inside dense toolbars.
- `.nodel-link` for theme-aware ordinary links outside rendered markdown.
- `.nodel-choice` for native checkbox and radio controls.
- `.nodel-card` for passive bordered surfaces and display content.
- `.nodel-panel` for larger section containers.
- `.nodel-popover` for dropdowns, autocomplete panels, and floating menus.
- `.nodel-list` for one card-level collection surface around dense related navigation rows.
- `.nodel-list-item` for linked or selectable rows; standalone items are bordered tappable rows, while items inside `.nodel-list` are flat and divided within the bordered collection.
- `.nodel-menu-item` for menu and autocomplete result buttons.
- `.nodel-menu-item-active` for the active menu item.
- `.nodel-section-heading` for small uppercase section/table headings.
- `.nodel-alert` for neutral loading or status messages.
- `.nodel-alert-sm` and `.nodel-alert-md` for compact and standard alert spacing.
- `.nodel-alert-danger` for error messages.
- `.nodel-toast-host` and `.nodel-toast` for app-level notifications.

Prefer semantic state classes over raw visual utility classes when state or public component API drives appearance. For example, use `.is-disabled`, `.is-unreachable`, or `.nodel-menu-item-active` when state drives appearance.

Semantic button sizing is touch-first: native `.nodel-button` controls use a 44px standard minimum height, and `.nodel-button-compact` is the intentional 36px dense-context exception. The `nodel-button` custom element defaults to a 56px touch minimum and exposes the same ladder explicitly with `size="sm"` at 36px, `size="md"` at 44px, and `size="lg"` at 56px. Use compact sizing only when the surrounding dense layout requires it, not as the default for touch controls.

The default styling is touch-first: interactive controls communicate tappability in their resting state and use pressed states instead of depending on hover. For dense navigation, combine a visible trailing affordance with the grouped list structure so the collection has one bordered boundary and each row retains a clear touch target. Core local and network node directories are the intentional exception: they are flat on the page canvas with persistent underlined names, no trailing navigation chevron, and a full-width target of at least 44px. Use `.nodel-card`, `nodel-text surface="card"`, `nodel-readout`, or other read-only components for non-interactive display. Avoid using inert buttons as passive status cards unless custom scripting will make them genuinely interactive.

One-off Tailwind utilities are appropriate for layout and component-specific structure, such as `flex`, `grid`, `gap-3`, `w-full`, `min-w-0`, `text-nodel-muted`, `bg-nodel-surface`, or responsive column classes.

```html
<button type="button" class="nodel-button nodel-button-primary">Save</button>

<input class="nodel-field w-full" type="search" placeholder="Filter" />

<div class="nodel-panel p-4">
  <p class="nodel-alert px-4 py-3 text-sm">Loading...</p>
</div>

<ul class="nodel-list">
  <li><a class="nodel-list-item px-3 py-2" href="first.html">First item</a></li>
  <li><a class="nodel-list-item px-3 py-2" href="second.html">Second item</a></li>
</ul>
```

Shared styling is backed by theme tokens such as `--nodel-bg`, `--nodel-fg`, `--nodel-surface`, `--nodel-border`, `--nodel-accent`, `--nodel-danger`, solid surface tokens such as `--nodel-card-background`, `--nodel-panel-background`, `--nodel-popover-background`, interactive control tokens such as `--nodel-control-background`, `--nodel-control-border`, `--nodel-control-active-background`, and `--nodel-control-active-border`, and radius tokens such as `--nodel-radius-control`, `--nodel-radius-card`, `--nodel-radius-panel`, and `--nodel-radius-popover`. RGB channel tokens use values such as `--nodel-bg: 250 250 250` and `rgb(var(--nodel-bg))`; complete colour tokens use values such as `--nodel-control-background: #303030` directly. Project-wide visual tokens should be added to `tailwind.config.ts` so component templates can use named utilities rather than repeated arbitrary values.

Cards are passive neutral surfaces, grouped lists use the card surface as one collection boundary, and panels provide a charcoal or near-white grouping step without routine elevation. Closed disclosure headers use the subtle theme surface; open headers match the background of their owning panel or schema card. Popovers, dialogs, drawers, and genuine editor-status overlays are the places where dedicated shadows distinguish floating UI. Enabled light fields remain white and dark controls use a separate charcoal control surface, so neither should be made to look disabled through a global opacity rule. The default font uses the native system stack. Theme styles include reduced-motion, increased-contrast, and forced-colours fallbacks, so use these semantic primitives rather than hard-coded gradients, shadows, or native-choice colours. CSS overrides should target documented semantic classes or custom-property tokens, preserve channel-triplet token formats, and avoid forcing a background onto an open disclosure summary when the owner may be a custom-styled container.

## Links

`nodel-link` preserves its child text and components while resolving exactly one destination source:

```html
<nodel-link href="https://example.org">Documentation</nodel-link>
<nodel-link node="Display Controller">Open controller</nodel-link>
<nodel-link event-binding="DisplayStatus">Open bound node</nodel-link>
```

- `href` accepts relative and HTTP(S) URLs. Unsafe schemes such as `javascript:` and `data:` are rejected.
- `node` posts the exact name to `/REST/nodeURLsForNode`. It prefers a valid current-origin address and otherwise uses the first valid HTTP(S) result in backend order.
- `event-binding` reads relative `REST/remote`, finds the explicitly named event binding, and resolves that binding's target node. It never infers a binding from a parent component.
- Node resolution immediately provides `/nodes.html?filter=<name>#Network` as a usable fallback. The fallback remains when direct discovery has no safe result or fails.
- Links use the current tab by default. Set `target="_blank"` to open a new context; V2 adds `noopener noreferrer` automatically.
- Loading and resolution failures are exposed through `aria-busy`, `aria-disabled`, and a polite status message. Changing destination attributes or disconnecting the component aborts obsolete requests.

Nested display content remains inside the native anchor:

```html
<nodel-link node="Lighting">
  <nodel-icon name="info" size="sm"></nodel-icon>
  Lighting controller
</nodel-link>
```

## Toast Notifications

`nodel-app` creates a `nodel-toast-host` automatically. Components can request app-level notifications by dispatching a bubbled `nodel-toast` event with `{ message, detail?, tone?, durationMs?, persistent?, id? }`.

Use `tone="success"` for completed saves, `tone="info"` for progress, `tone="warning"` for partial completion, and `tone="danger"` for failures. Reuse `id` to update an existing toast, such as replacing a persistent restart progress toast with the final refresh result.

## Confirm Dialogs

`nodel-app` creates a `nodel-confirm-host` automatically. Components can request confirmation by dispatching a bubbled `nodel-confirm` event with `{ title?, text?, confirmLabel?, cancelLabel?, tone?, mode?, codeSignal?, resolve }`; the host opens an accessible modal dialog and calls `resolve(true)` only after the user confirms.

Touch controls that support confirmation expose `confirm`, `confirm-title`, `confirm-text`, `confirm-label`, `cancel-label`, `confirm-tone`, `confirm-mode`, and `confirm-code-signal`. The action is called only after confirmation.

`confirm-mode="standard"` is the default. `confirm-mode="code"` displays a numeric keypad and compares the entered digits with the latest local signal selected by `confirm-code-signal`, which defaults to `ConfirmCode`. The attribute takes a local signal alias only (no property path). Local aliases use Java `SimpleName` identity: aliases match when their nonempty Java matching keys are equal, including case and supported separator/diacritic normalization. If a name reduces to an empty key, only the exact same alias string matches. Code mode remains disabled while activity is loading or disconnected, when the signal is missing, or when its value is not a digit string or non-negative integer. String values preserve leading zeroes. If the expected value changes while the dialog is open, the entered digits are cleared. The expected code is never rendered by the confirmation host.

```html
<nodel-button
  action="Shutdown"
  confirm-mode="code"
  confirm-code-signal="ConfirmCode"
  confirm-title="Confirm shutdown"
  confirm-text="Enter the operator code"
  confirm-tone="danger">
  Shutdown
</nodel-button>
```

Code confirmation is a client-side accidental-action/operator interlock, not authentication or authorization. The signal value reaches the browser and may still be visible in a separately rendered activity log. Server-side permissions remain responsible for securing actions.

## Control Action Phases

Interactive controls share one action contract. A plain `action="Name"` or `join="Name"` performs one committed backend call for the user interaction: button `click`, toggle `toggle`, select/segmented/palette swatch `select`, stepper/fader final `commit`, and D-pad `click` or momentary `press` depending on `press-mode`. Extra backend calls require explicit `actions="Name:phase"` entries.

The shared action parser accepts comma or semicolon separated entries. `arg-type="number"` and `arg-type="json"` are strict: invalid values dispatch the control's `*-error` event and do not call the backend. Boolean parsing uses the same locale-independent vocabulary as signal truthiness.

Controls that expose continuous or momentary phases use deterministic ordering. `press` runs before `release`; throttled `live` updates are separate from the final `commit`; and delayed confirmations or network completions from older selections cannot overwrite a newer local selection. Error and change events include `action`, `phase`, `phases`, `value` where applicable, `arg`, `payload`, `results`, `failures`, `committed`, and `live` when those fields apply.

An action button requests an operation; it does not itself report completion. When the backend reports the resulting state through a signal, show that signal beside the Reset action. Keep the label outside `nodel-text` because the bound text content is replaced when the signal value arrives; the surrounding polite status region announces the reported value:

```html
<nodel-group label="Touch panel">
  <nodel-button action="ResetPanel">Reset panel</nodel-button>
  <div role="status" aria-live="polite">
    <span>Current status: </span>
    <nodel-text signal="Status">Waiting</nodel-text>
  </div>
</nodel-group>
```

`Status` is a literal local signal alias. The example button sends `ResetPanel`; the separate signal reports the current backend status, which may change to a reset result if the backend implements that behavior. It is not a generic “Reset sent” acknowledgement, and a changed value alone does not prove that this particular request caused it. Use the backend's actual signal semantics for the state the operator needs to verify. This pattern needs no `nodel-button` behavior or public API change. The `Status` alias is also used by the `nodel-text` signal test fixture (`test/nodel-text.test.ts`).

## Host Connectivity

`nodel-app` creates one shared `nodel-connectivity-host` and listens for same-origin host reachability. Custom pages default to `offline-mode="modal"`: a non-dismissible alert dialog blocks pointer and keyboard interaction with page controls until the current Nodel host responds again. Core administration pages use `offline-mode="overlay"`, which displays a fixed warning above the page without shifting layout or blocking controls.

```html
<nodel-app offline-mode="modal">
  ...
</nodel-app>
```

Browser offline events take effect immediately. A failed same-origin REST request or node activity transport is confirmed with a lightweight host probe before the global offline state appears. HTTP responses, including `4xx` and `5xx` application errors, prove that the host is reachable and remain visible through the originating component's normal error handling. Aborted requests and failures from remote or cross-origin nodes do not mark the current host offline.

While offline, V2 retries with bounded backoff and clears the global state after a successful response. Recovery does not reload the page, so active navigation, entered values, and other in-memory UI state are retained. Use modal mode for touch/operator pages where controls must not remain actionable; use overlay mode for administration pages where cached or local interface actions should remain available.

## Toolbar Icon

`nodel-toolbar` accepts:

- `show-host-icon` to opt in to the generated host identicon and host link.
- `icon-src` for the image path.
- `icon-alt` for alternative text.

Custom toolbars hide the generated host icon by default. Add the presence-only `show-host-icon` attribute when a custom page should expose it. Core pages combine that opt-in with the stable v2 logo asset:

```html
<nodel-toolbar show-host-icon icon-src="./v2/img/logo.png"></nodel-toolbar>
```

The toolbar logo (`icon-src`), generated host icon (`show-host-icon`), and browser favicon are independent. `icon-src` does not enable the host icon or change the favicon, and an authored favicon is never replaced. Existing custom pages that relied on the previously implicit toolbar host icon must add `show-host-icon` during migration.

The visible title is omitted by default on host pages. On node pages, the toolbar fetches relative `REST/` and uses the node display name as the default title. A `nodel-app` `signal` or `signals` binding targets `title` by default and updates both `document.title` and the default toolbar title. An explicit `nodel-toolbar title="..."` remains the visible toolbar override; the starter intentionally supplies one so custom UI authors can replace it. `icon-alt` defaults to the resolved title when one is available, otherwise it remains empty.

```html
<nodel-app signal="DisplayTitle">
  <nodel-toolbar></nodel-toolbar>
  ...
</nodel-app>
```

Signal aliases named `Title` are not globally special; dynamic titles require this explicit binding.

When the document has no authored `link[rel~="icon"]`, `nodel-app` creates a generated host favicon.

Toolbars remain in normal document flow by default. Below `640px`, branding/actions occupy the first row and page navigation moves to a horizontally scrollable second row. Nested page menus remain keyboard accessible and use a viewport-clamped overlay on small screens so they are not clipped by the navigation strip. Only the core node page (`nodel.html`) opts its toolbar into sticky positioning on narrow or short-landscape viewports. The safe-area inset is reserved once by the core app's normal-flow top padding and positions the sticky toolbar; the toolbar observes its border box and adds the same inset to document scroll padding so anchors and keyboard-focused content clear the full visible bar. The measurement is removed when the breakpoint stops matching or the toolbar disconnects. The node-menu drawer restores its opening scroll position and manages modal focus with `preventScroll`; fixed toast focus likewise does not shift the route underneath. Authored toolbars and `nodes.html` remain static. Sticky toolbar menus stay above page content, while dialogs and toast overlays remain above the toolbar.

Authored pages use the ordinary static toolbar markup; the core-page sticky opt-in is an internal implementation detail and should not be copied into authored pages:

```html
<nodel-app>
  <nodel-toolbar title="My dashboard"></nodel-toolbar>
  ...
</nodel-app>
```

`nodel-node-menu` can be placed in the toolbar action slot on node pages. It renders a hamburger button that opens a right-side drawer with theme selection, node rename, restart, delete, custom UI links, and host reference links.

## Page Navigation

`nodel-app` automatically builds toolbar navigation from declared `nodel-page` elements.

A top-level page becomes a top-level navigation item:

```html
<nodel-page title="Overview">...</nodel-page>
```

A top-level page containing direct child pages becomes a menu group. The child pages become submenu items:

```html
<nodel-page title="Areas">
  <nodel-page title="Upstairs">...</nodel-page>
  <nodel-page title="Downstairs">...</nodel-page>
</nodel-page>
```

Use `nav-id` when a page needs a stable explicit hash target:

```html
<nodel-page title="Main Overview" nav-id="Overview">...</nodel-page>
```

If `nav-id` is omitted, the ID is generated from the title by keeping only ASCII letters and digits, matching the v1 concept.

Prefer omitting `nav-id` on core pages unless the generated title-based ID is not sufficient.

`title`, `nav-label`, and `nav-id` are initialization-time navigation inputs consumed by the parent `nodel-app`. Set them in authored markup before connection; changing them after connection is unsupported. Use visible heading components for content that must update dynamically.

Pages can call one or more current-node actions whenever they are activated:

```html
<nodel-page title="Presentation" action="PreparePresentation"></nodel-page>
<nodel-page title="Preview" actions="Prepare; SelectPreview" arg='{"source":"preview"}' arg-type="json"></nodel-page>
```

- `action` and `actions` use the shared action-binding parser. Multiple names are separated with semicolons or commas.
- `arg-type` accepts `string`, `number`, `boolean`, or `json`.
- Omitting `arg` sends an empty object payload, matching V1 page-action behavior.
- Actions run once for initial/hash activation and for every explicit navigation selection, including reselection of the active page.
- Navigation updates immediately. Failures appear through the app toast host and do not return the user to the previous page.
- DOM mutation rediscovery does not reactivate the current page.

## Theme

`nodel-app` owns theme resolution. The theme is controlled with the `theme` attribute and mirrored to `document.documentElement.dataset.theme`.

Omit `theme` to use the stored preference, then the system color scheme. Explicit `theme="light"` or `theme="dark"` overrides both. `theme="default"` remains a compatibility reset alias for the stored/system behavior; prefer omission in new pages.

Add the following synchronous bootstrap before the stylesheet in authored pages to avoid a first-paint mismatch. It accepts only `light` and `dark`, uses a valid root theme first, then storage, then the system preference, and falls back safely when storage or media queries are unavailable.

```html
<script>
  (() => {
    const root = document.documentElement;
    let theme = root.dataset.theme;
    if (theme !== 'light' && theme !== 'dark') {
      try {
        const stored = window.localStorage.getItem('nodel.theme');
        theme = stored === 'light' || stored === 'dark' ? stored : undefined;
      } catch {}
    }
    if (theme !== 'light' && theme !== 'dark') {
      try {
        theme = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      } catch {
        theme = 'light';
      }
    }
    root.dataset.theme = theme;
  })();
</script>
<link rel="stylesheet" href="./v2/nodel-webui.css" />
```

An app with no explicit or stored preference follows live system changes. An app without an explicit theme also follows valid preference changes from other tabs. For a fixed app theme, `nodel-app theme="light|dark"` is sufficient: the stylesheet recognizes the explicit app value before upgrade, and the connected app mirrors it to the root afterward. No matching root `data-theme` or theme toggle is needed for a fixed-theme page.

`nodel-theme-toggle` renders an accessible slider switch and persists the selected light/dark preference. It is included in `nodel-node-menu` by default on node pages. It uses Font Awesome's free solid `sun` and `moon` icons by default. Enable licensed icon sets through the isolated Pro-local build commands (`npm run build:pro:preview`, `npm run build:pro`, `npm run deploy:local:pro`) and `NODEL_FONTAWESOME_PRO_DIR` / `FONTAWESOME_PACKAGE_TOKEN` instead of editing component internals.

## Layout

Use `nodel-row` and `nodel-column` for page composition. Keep the markup close to the shape of the page, not the implementation details.

`nodel-page` establishes the optional height context for its active leaf content. Set `min-height="viewport"` when the page should receive at least the dynamic available viewport height; omit the attribute, or set `min-height="auto"`, for ordinary document flow. `auto` is the safe default, and invalid values also normalize to `auto`. Only the active leaf page receives viewport sizing: a navigation-group page containing child pages does not become a viewport leaf.

Viewport sizing is a minimum, not a fixed or clipped height. Intrinsic content, control minimums, and focusable content can enlarge the document when necessary, so a deliberately short viewport remains scrollable and the last control remains reachable and focusable.

Inside a viewport leaf, normal-flow toolbar content and a normal-flow footer consume their natural height before page content receives the remainder. A fixed footer stays out of flow and the nearest `nodel-app` reserves its measured wrapped height once, including the safe-area inset. Removing the footer removes that reservation. Fixed toast, confirmation, and connectivity hosts do not consume page layout space.

Direct `nodel-row` children and direct `nodel-group[fill]` or `nodel-control-grid[fill]` children of the viewport page share the height remaining after natural-height siblings equally, subject to intrinsic minimums. Rows and columns propagate that allocation automatically; do not add `fill` to `nodel-page`, `nodel-row`, or `nodel-column`. A direct page-level filled group or grid is supported in this context and may share space with natural-height siblings.

The existing column rule remains separate: a filled group or grid consumes column height only when it is the sole visible substantive direct child of that column. It does not invent height for an auto-height page or column.

`nodel-row` uses a responsive 12-column grid. `nodel-column` defaults to full width, equivalent to `span="12"`.

Responsive column spans follow Tailwind's mobile-first breakpoint model using Tailwind's default breakpoint widths:

- `span` is the base layout, including the 480px layout used by compact touch pages.
- `sm` applies from `640px`.
- `md` applies from `768px`.
- `lg` applies from `1024px`.
- `xl` applies from `1280px`.
- `2xl` applies from `1536px`.

Use `md="6"` for full width on small screens and half width from medium screens upward.

```html
<nodel-row>
  <nodel-column>Full width</nodel-column>
</nodel-row>

<nodel-row>
  <nodel-column md="6">Left half on medium screens</nodel-column>
  <nodel-column md="6">Right half on medium screens</nodel-column>
</nodel-row>

<nodel-row>
  <nodel-column md="6" lg="4" xl="3">Responsive content</nodel-column>
</nodel-row>
```

`nodel-page title="..."` is used for generated navigation labels. It does not render a visible page heading. Add explicit heading/content components inside the page when a visible title is needed.

Columns also support bounded visual ordering with `order`, `sm-order`, `md-order`, `lg-order`, `xl-order`, and `2xl-order`. Values are integers clamped to `-12..12`; omitted values preserve source order, and each breakpoint inherits the previous order.

```html
<nodel-row>
  <nodel-column order="2" md-order="0">Primary in source order</nodel-column>
  <nodel-column order="1" md-order="0">Visually first on small screens</nodel-column>
</nodel-row>
```

Ordering changes visual layout only. Keep the authored source sequence logical for keyboard and screen-reader users; do not use visual order to create a reading sequence that contradicts the DOM.

## Footer

`nodel-footer` preserves arbitrary text, links, buttons, and other children inside a semantic `footer`. It remains in normal document flow by default.

```html
<nodel-footer>
  <span>Controller ready</span>
  <nodel-link href="#Details">Details</nodel-link>
</nodel-footer>
```

Add `fixed` only for V1-style touch pages that need persistent bottom actions. Fixed mode respects the device safe-area inset and measures its wrapped height so the nearest `nodel-app` reserves matching bottom space. The viewport page fills the space after that reservation; it does not subtract the footer a second time. Removing or disconnecting the fixed footer removes the reservation. Pages with no fixed footer receive no extra spacing. Normal-flow footers remain ordinary content and are consumed before the viewport page remainder is allocated.

## Touch Controls

Use `nodel-control-grid` for equal-cell touch-control layouts inside normal page columns. It is separate from `nodel-row` and `nodel-column`: rows and columns compose the page, while the control grid divides the width available to controls. In a viewport leaf, `fill` may also be placed on a direct group or control grid child of the page; direct filled children share the page remainder equally. In a normal column, add `fill` only when the group or control grid is the sole visible substantive direct child; the child requests height already supplied by that column and does not create page or viewport height.

Use `nodel-group` for visible control labels, passive card/panel surfaces, padding, and grouping. Control `label` attributes are accessibility-only fallback labels; they no longer render visible captions. When a labelled group contains exactly one direct labelable control with no explicit `label`, `aria-label`, or `aria-labelledby`, the group automatically labels that child for accessibility.

```html
<nodel-row>
  <nodel-column md="6">
    <nodel-group label="Transport">
      <nodel-control-grid columns="4">
        <nodel-button>Power</nodel-button>
        <nodel-button variant="primary">Arm</nodel-button>
        <nodel-button variant="success">Start</nodel-button>
        <nodel-button variant="danger">Stop</nodel-button>
      </nodel-control-grid>
    </nodel-group>
  </nodel-column>
</nodel-row>
```

Groups can also be the direct grid cells:

```html
<nodel-control-grid columns="2">
  <nodel-group label="Navigate">
    <nodel-pad action="Navigate" center="show"></nodel-pad>
  </nodel-group>
  <nodel-group label="Colour">
    <nodel-palette action="SetColour" signal="Colour" picker="native"></nodel-palette>
  </nodel-group>
</nodel-control-grid>
```

Supported `nodel-control-grid` attributes:

- `columns`
- `sm`
- `md`
- `lg`
- `xl`
- `2xl`
- `fill`

Column counts are mobile-first and normalized to 1-12. A grid fills its parent width. Children naturally take the width of one grid cell; if there are more children than columns, they wrap to later rows.

Inside `nodel-column`, `fill` is a safe no-op unless the filled group or control grid is the only visible substantive direct child. Whitespace and comments do not count, and a sibling with native `hidden` may remain as a conditional alternative. Multiple visible substantive children leave normal column flow unchanged. Visibility-controlled alternatives may take turns filling at runtime; if alternatives overlap, runtime visibility remains authoritative. Fill only consumes height supplied by its context, so an auto-height column does not invent extra height. The separate direct-page context requires an active viewport leaf and allows direct filled children to share its remainder. Responsive row spans can change the available height and should be treated as a layout caveat rather than a fixed height guarantee.

```html
<nodel-column>
  <nodel-group fill label="Transport">
    <nodel-control-grid>
      <nodel-button>Power</nodel-button>
      <nodel-button>Start</nodel-button>
    </nodel-control-grid>
  </nodel-group>
</nodel-column>
```

Add `fill` directly to a one-column control grid when its wrapped rows should share the available height equally. Each row uses the established control minimum, so fractional rows expand evenly without making controls smaller than their touch minimum. The group’s internal composition is unchanged: it still owns its label, surface, padding, and nested content.

```html
<nodel-column>
  <nodel-control-grid fill>
    <nodel-button>One</nodel-button>
    <nodel-button>Two</nodel-button>
    <nodel-button>Three</nodel-button>
  </nodel-control-grid>
</nodel-column>
```

For a direct page-level filled grid, opt into the viewport page and let natural content share the remainder:

```html
<nodel-page title="Controls" min-height="viewport">
  <nodel-title level="1">Controls</nodel-title>
  <nodel-control-grid fill columns="2">
    <nodel-button>One</nodel-button>
    <nodel-button>Two</nodel-button>
    <nodel-button>Three</nodel-button>
    <nodel-button>Four</nodel-button>
  </nodel-control-grid>
</nodel-page>
```

Rows and columns carry a page allocation without layout attributes of their own:

```html
<nodel-page title="Scenes" min-height="viewport">
  <nodel-row>
    <nodel-column span="6"><nodel-group fill label="Scene A">...</nodel-group></nodel-column>
    <nodel-column span="6"><nodel-control-grid fill>...</nodel-control-grid></nodel-column>
  </nodel-row>
</nodel-page>
```

Supported `nodel-group` attributes:

- `label`: visible group label and auto-label source for one direct child control.
- `surface="card|panel|none"`: passive group surface. Defaults to `card`.
- `padding="default|compact|none"`: group interior padding. Defaults to `default`.
- `fill`: request available height as the sole visible substantive child of a `nodel-column`, or as a direct child sharing the remainder of an active viewport leaf page.

`nodel-group` intentionally has no column attributes. Put a control grid inside a group when the group should contain equal cells, or put groups inside a control grid when each labelled surface should be one cell.

```html
<nodel-control-grid columns="3">
  <nodel-group label="Card Default">
    <nodel-button variant="primary">Primary action</nodel-button>
  </nodel-group>
  <nodel-group label="Panel Compact" surface="panel" padding="compact">
    <nodel-readout value="Ready"></nodel-readout>
  </nodel-group>
  <nodel-group label="No Surface" surface="none" padding="none">
    <nodel-button tone="outline">Outline action</nodel-button>
  </nodel-group>
</nodel-control-grid>
```

Nested grids are supported for mixed layouts. An unconfigured vertical fader expands to use extra height in its parent, so it can sit beside a stack of buttons:

```html
<nodel-control-grid columns="2">
  <nodel-group label="Volume" surface="none">
    <nodel-fader></nodel-fader>
  </nodel-group>
  <nodel-control-grid columns="1">
    <nodel-button>Mute</nodel-button>
    <nodel-button>Speech</nodel-button>
    <nodel-button>Music</nodel-button>
  </nodel-control-grid>
</nodel-control-grid>
```

Use `nodel-control-space` for deliberate empty cells. It is scoped to control-grid layout rather than general page spacing.

```html
<nodel-control-grid columns="1">
  <nodel-button>One</nodel-button>
  <nodel-button>Two</nodel-button>
  <nodel-button>Three</nodel-button>
  <nodel-control-space></nodel-control-space>
</nodel-control-grid>
```

`nodel-button` renders a touch-sized native button. Without an `action`, it is inert and can be used for examples or custom scripting. With an `action`, it posts to the current node's relative `REST/actions/<name>/call` endpoint, so action-enabled buttons should be used from a node page.

Action-capable controls (`nodel-button`, `nodel-toggle`, `nodel-pad`, `nodel-stepper`, `nodel-fader`, `nodel-select`, `nodel-segmented`, `nodel-palette`, and page activation) own their action work for the current connection only. Disconnecting aborts pending confirmation and request work, prevents queued phases or bindings from beginning, and suppresses stale completion, error, rollback, and change events. Reconnecting starts fresh work without waiting for an old request to settle; a request already accepted by the node cannot be undone. When an action sequence partly fails, its error event includes both `results` for completed successful actions and `failures` for unsuccessful actions.

## Keyboard Shortcuts

`nodel-shortcut` is a nonvisual declaration. It must be a direct child of `nodel-app`, is app-global rather than page-scoped, and authors should provide separate visible or accessible discoverability text when users need to know the shortcut. It has no rendered control or button API. `<nodel-button hidden>` remains ordinary native button behavior and is unrelated to shortcut registration; this feature does not change `nodel-button`.

```html
<nodel-app>
  <nodel-shortcut key="F2" action="FirstAction"></nodel-shortcut>
  <nodel-shortcut key="F3" action="SecondAction"></nodel-shortcut>
  <nodel-shortcut key="K" ctrl shift action="OpenDiagnostics"></nodel-shortcut>
  <nodel-page title="Display">
    <nodel-text>F2: first action; F3: second action; Ctrl+Shift+K: diagnostics.</nodel-text>
  </nodel-page>
</nodel-app>
```

The `key` value is the exact, case-sensitive `KeyboardEvent.key`: `F2` and `F3` are distinct values, `key="K"` does not match `k`, and a literal Space is written as `key=" "`. Character keys depend on the active keyboard layout; physical-position matching through `KeyboardEvent.code` is not supported. `ctrl`, `alt`, `shift`, and `meta` require exact equality, so omitted modifiers must be absent and an extra modifier prevents a match. Only `keydown` is handled. A non-repeating keydown activates once; matching repeat events remain consumed without activating again. Browser- and OS-reserved keys may be intercepted before a page receives them, so delivery cannot be guaranteed.

Use the shared action and confirmation contract for ordered trigger actions and typed arguments:

```html
<nodel-shortcut key=" " actions="FirstAction; SecondAction:trigger" arg="42" arg-type="number" label="run the sequence" confirm="Run this sequence?">
</nodel-shortcut>
```

A unique eligible declaration consumes the matching event with `preventDefault()` and propagation stopping before focused controls or document handlers run. A busy declaration continues consuming its chord. Two or more eligible declarations for the exact chord, including declarations in different apps, fail closed: the event is consumed, no action runs, and one conflict event is reported. Conflict `count` is exact, while `key` and the document-order `ids` prefix in the event detail are bounded for allocation; no elements or events are included in that detail. `disabled`, native `hidden`, common visibility-hidden state, and a hidden app are the explicit opt-out conditions; invalid placement or action configuration also cannot claim a key.

Capture occurs on `window` in the capture phase. Matching remains active over inputs, contenteditable elements, CodeMirror editors, inert branches, open modals, and offline presentation, and can override typing or native activation. This is deliberately author-managed: avoid unsafe printable or activation keys, and use `disabled` or common visibility when a state should opt out. Shortcut action errors, confirmation cancel/confirm, and focus restoration use the existing control action layer.

## Templates

Use `nodel-template` with a native HTML `<template>` child when repeated page fragments only differ by a small set of names, labels, actions, or signals. The native template stays inert in source markup, and `nodel-template` renders placeholder-filled clones as siblings so repeated controls remain direct children of their parent layout.

```html
<nodel-control-grid columns="2" md="4">
  <nodel-template name="Zone" repeat="4" start="1">
    <template>
      <nodel-button join="{{item}}" variant="primary" tone="soft">
        {{name}} {{number}}
        <nodel-status-indicator signal="{{item}}Online" label="{{name}} {{number}} online"></nodel-status-indicator>
      </nodel-button>
    </template>
  </nodel-template>
</nodel-control-grid>
```

Define a shared native template once and reuse it from multiple locations with `template="id"`:

```html
<template id="zone-button-template">
  <nodel-button join="{{item}}" variant="primary" tone="soft">
    {{name}} {{number}}
  </nodel-button>
</template>

<nodel-control-grid columns="2" md="4">
  <nodel-template template="zone-button-template" name="Zone" repeat="4"></nodel-template>
</nodel-control-grid>

<nodel-control-grid columns="1">
  <nodel-template template="zone-button-template" name="Output" repeat="2"></nodel-template>
</nodel-control-grid>
```

Supported `nodel-template` attributes:

- `template`: `id` of a shared native `<template>` element. When omitted, the first direct child `<template>` is used.
- `repeat`: number of clones to render, default `1`, clamped to a safe range.
- `start`: first numeric value for `{{number}}`, default `1`.
- `step`: increment between numeric values, default `1`.
- `name`: base name for `{{name}}` and `{{item}}`.
- `data-*`: custom placeholder values. For example, `data-action-prefix="SetZone"` exposes both `{{action-prefix}}` and `{{actionPrefix}}`.

Built-in placeholders:

- `{{index}}`: zero-based iteration index.
- `{{number}}`: numeric value for this clone.
- `{{name}}`: exact `name` attribute value.
- `{{item}}`: `name` followed by `number`, such as `Zone1`.
- `{{repeat}}`: normalized repeat count.

Placeholders are replaced in text nodes and attribute values only. Unknown placeholders are left unchanged, and no JavaScript or raw HTML is evaluated.

Touch media components are child-aware. `nodel-image` and `nodel-icon` occupy a full control-grid cell when they are direct grid children, and render inline when placed inside `nodel-button`. `nodel-status-indicator` is intended for button content for now; inside a button it is overlaid in the top-right corner and stays out of inline or stacked content flow. Components keep their own signal behavior; the button only arranges them.

`nodel-fader` renders a touch-first level slider. It does not include a meter by default; the filled track shows the current set position. Add an explicit `nodel-meter` child when live level display is needed. It defaults to a vertical fader so it naturally occupies a compact control-grid cell and can sit beside a stack of related controls. Dragging is relative to the current value: touching the track begins a drag, but does not jump the level to the touched position. During drag, action calls are throttled and a final exact value is sent when the drag ends. Add `increment` or `nudge` to show +/- controls; `nudge` sets the increment amount and defaults to `step`. Use `nodel-group` for visible fader captions.

Supported `nodel-fader` attributes:

- `orientation="vertical|horizontal"`
- `compound-align="bottom|center|top"` as the preferred values; `end|right`, `start|left`, and `middle` are compatibility aliases
- `variant="default|primary|success|info|warning|danger|ghost"`
- `tone="solid|soft|outline"`
- `min`, `max`, `step`
- `unit="percent|db|none"`
- `value`
- `nudge`
- `increment`
- `action`
- `actions="ActionName:phase; OtherAction:phase"` with phases `live` and `commit`
- `join="Name"` as shorthand for `action="Name" signal="Name"`
- `arg-type="number|string|json"`
- `disabled`
- `readout="show|hide"`
- `visual="default|mixer"`
- `readout-position="auto|below"`
- `label` as an accessibility-only fallback label
- `live-interval`
- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with targets `value`, `label`, and `disabled`

`nodel-meter` renders a read-only signal-driven level meter. It can be a standalone control-grid tile or a compact child inside a fader rail. Percent values default to `0..100`; dB values default to `-60..+10`. Percent and raw numeric meters default to `curve="linear"`; dB meters default to `curve="vu"` for audio-style display. Override the display curve with `curve="linear"`, `curve="vu"`, or the `curve="audio"` alias.

Supported `nodel-meter` attributes:

- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with targets `value`, `peak`, and `label`
- `value`
- `min`, `max`
- `unit="percent|db|none"`
- `curve="linear|vu|audio"`
- `orientation="vertical|horizontal"`
- `warn`, `danger`
- `peak="off|hold"`
- `readout="show|hide"`
- `label`

`nodel-toggle` renders a touch switch for boolean actions and signal feedback. It is switch-only: use `nodel-segmented` with two options when an Off/On segmented look is desired. Toggle states are `off`, `on`, `partially-off`, and `partially-on`; partial states use warning styling and expose `aria-checked="mixed"`. Use `nodel-group` for the visible label describing what the switch affects.

The default toggle surface is transparent, matching the fader's no-card treatment. `variant`, `off-variant`, and `tone` affect the switch track/state, not an outer card surface. Visible state text is hidden by default because the switch visual and ARIA state carry the state; set `state-label="show"` if text such as `On` or `Partial On` should be rendered. Use `off-icon` and `on-icon` for compact visual state cues inside the switch thumb. Icons render even when `state-label="hide"`; they are visual only and the switch accessible state still comes from `role="switch"` and `aria-checked`.

Supported `nodel-toggle` attributes:

- `action`
- `actions="ActionName:phase; OtherAction:phase"` with phases `toggle`, `on`, and `off`
- `join="Name"` as shorthand for `action="Name" signal="Name"`
- `on-arg`, default `true`
- `off-arg`, default `false`
- `arg-type="boolean|string|number|json"`
- `value`
- `on-value`, `off-value`, `partial-on-value`, `partial-off-value`
- `label` as an accessibility-only fallback label
- `on-label`, `off-label`
- `on-icon`, `off-icon`
- `state-label="hide|show"`
- `variant="default|primary|success|info|warning|danger"`
- `off-variant="default|primary|success|info|warning|danger"`
- `tone="solid|soft|outline"`
- `disabled`
- `confirm`, `confirm-title`, `confirm-text`, `confirm-label`, `cancel-label`, `confirm-tone`, `confirm-mode`, `confirm-code-signal`
- `signal="SignalName"` as shorthand for `state`
- `signals="SignalName:target"` with targets `state`, `label`, and `disabled`

```html
<nodel-group label="Theme">
  <nodel-toggle action="SetTheme" signal="Theme" off-label="Light" on-label="Dark" off-icon="sun" on-icon="moon" state-label="show"></nodel-toggle>
</nodel-group>
<nodel-group label="Power">
  <nodel-toggle action="SetPower" signal="Power" off-icon="power" on-icon="success"></nodel-toggle>
</nodel-group>
<nodel-toggle join="Power" variant="success" off-variant="danger"></nodel-toggle>
<nodel-toggle signal="Power" actions="PowerOn:on; PowerOff:off"></nodel-toggle>
<nodel-group label="Shutdown">
  <nodel-toggle action="Shutdown" confirm-text="Shut down the device?" confirm-tone="danger"></nodel-toggle>
</nodel-group>
```

`nodel-segmented` renders a mutually exclusive option group using direct `nodel-button` children. The group preserves child content, marks the matching child active from `value`/`signal`, and captures child clicks so one shared group action is called.

Supported `nodel-segmented` attributes:

- `action`
- `actions="ActionName:phase; OtherAction:phase"` with phase `select`
- `join="Name"` as shorthand for `action="Name" signal="Name"`
- `arg-type="string|number|boolean|json"`
- `value`
- `variant="default|primary|success|info|warning|danger"`
- `tone="solid|soft|outline"`
- `orientation="horizontal|vertical"`
- `disabled`
- `allow-deselect`
- `label` as an accessibility-only fallback label
- `confirm`, `confirm-title`, `confirm-text`, `confirm-label`, `cancel-label`, `confirm-tone`, `confirm-mode`, `confirm-code-signal`
- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with targets `value`, `label`, `disabled`, and `options`
- `options-signal="SignalName[.path]"` as shorthand for `signals="SignalName[.path]:options"`
- `options-loading-label`, `options-empty-label`, and `options-error-label` for dynamic option state text. Defaults are `Loading options...`, `No options`, and `Options unavailable`.

Child `nodel-button` options use `value` first, then `arg`, then their text content as the selection value. Option-level confirm attributes override the group confirm settings for that option.

Dynamic options replace the active child options after the first valid options signal payload. Authored child buttons remain usable while options are loading and are restored if the options binding is removed. Payloads must be arrays with at most 200 entries. Entries may be scalar strings, finite numbers, booleans, `{ value, label }`, or v1 `{ key, value }` objects where `key` is the action value and `value` is the label. For v1 objects, an empty or missing `key` falls back to the scalar `value`; nested, array, or otherwise non-scalar keys are invalid. Signal-provided labels are assigned as text, not HTML. Malformed, duplicate, nested, blank, non-array, or oversized payloads are rejected atomically; the last valid option set remains visible and the host reflects `data-options-state="error"`. A valid empty array reflects `data-options-state="empty"`. Dynamic option data cannot define actions, confirmation, variants, tones, icons, or arbitrary attributes.

Dynamic option controls dispatch `nodel-options-updated` after a valid payload with `{ count, state }`, and `nodel-options-error` after a rejected payload with `{ message, issues }`. Raw signal payloads are not included in error events. Signal-data errors use inline status text rather than toasts; action failures still use the existing control error events and toast behavior.

Use `options-signal="Name"` or `signals="Name:options"` for collection bindings. Aggregated collection targets such as `signals="Name:options(any)"` and `signals="Name:options(all)"` are invalid because option arrays cannot be boolean-aggregated.

`nodel-segmented` exposes a native radiogroup model: the host has `role="radiogroup"`, each inner native option button has `role="radio"`, and the selected option has `aria-checked="true"`. The selected enabled option is the roving tab stop; otherwise the first enabled option is tabbable. Horizontal groups use Left/Right arrows with wrapping, vertical groups use Up/Down arrows with wrapping, and Home/End jump to the first/last option. Arrow navigation follows the normal selection path, including confirmation, shared action calls, typed argument parsing, busy state, and action failure behavior.

```html
<nodel-group label="Source">
  <nodel-segmented action="SetSource" signal="Source">
    <nodel-button value="HDMI 1">HDMI 1</nodel-button>
    <nodel-button value="HDMI 2">HDMI 2</nodel-button>
    <nodel-button value="USB-C">USB-C</nodel-button>
  </nodel-segmented>
</nodel-group>
<nodel-group label="Mode">
  <nodel-segmented orientation="vertical" signals="AvailableModes:options; CurrentMode:value" action="SetMode">
    <nodel-button value="Auto">Auto</nodel-button>
  </nodel-segmented>
</nodel-group>
```

`nodel-select` renders a touch-friendly picker for larger option sets. Use direct `nodel-button` children as options; the selected value is taken from `value`, then `arg`, then text content. It supports `action`, `actions="Action:select"`, `join`, `arg-type`, `variant`, `tone`, `disabled`, `allow-deselect`, `signal`, `signals="Name:value; Lock:disabled"`, dynamic `options` bindings, and the standard confirmation attributes.

Set `placement="bottom"` or `placement="top"` for an explicit option-panel side. The default `placement="auto"` measures space above and below the trigger inside the visual viewport whenever the picker opens, resizes, or scrolls, then uses the side that fits best. Placement changes only CSS position; option DOM and keyboard order remain unchanged.

`nodel-select` uses the same dynamic option payload contract as `nodel-segmented`. Bind options with `options-signal="AvailableSources"` or `signals="AvailableSources:options"`. The selected value is preserved when it disappears from a dynamic list; the trigger displays the raw selected value until a matching option returns or the user selects a different option. Loading, empty, and error state labels are exposed through `data-options-state` and inline `aria-live` status text rather than toasts. The default labels are `Loading options...`, `No options`, and `Options unavailable`.

`nodel-select` exposes a native listbox model while open: the panel has `role="listbox"` and an accessible name, each inner native option button has `role="option"`, and the selected option has `aria-selected="true"`. Enter/Space toggles the trigger. ArrowDown opens and focuses the selected or first option; ArrowUp opens and focuses the selected or last option. In the open list, ArrowUp/ArrowDown wrap, Home/End jump, Enter/Space selects, Escape closes and returns focus to the trigger, and Tab closes without trapping focus. Only one option is in the native tab sequence while the list is open.

```html
<nodel-group label="Source">
  <nodel-select action="SetSource" signal="Source">
    <nodel-button value="HDMI 1">HDMI 1</nodel-button>
    <nodel-button value="HDMI 2">HDMI 2</nodel-button>
    <nodel-button value="USB-C">USB-C</nodel-button>
  </nodel-select>
</nodel-group>
<nodel-group label="Dynamic source">
  <nodel-select options-signal="AvailableSources" signal="CurrentSource" action="SetSource" value="Fallback">
    <nodel-button value="Fallback">Fallback source</nodel-button>
  </nodel-select>
</nodel-group>
```

v1 migration examples:

- `dynamicselect data="List" event="Selected" action="Selected"` becomes `nodel-select options-signal="List" signal="Selected" action="Selected"`.
- `dynamicbuttongroup data="List" join="Selected"` becomes `nodel-segmented orientation="vertical" options-signal="List" join="Selected"`.

`nodel-stepper` renders large `-` and `+` controls with a central readout for precise numeric changes. It supports `min`, `max`, `step`, `value`, `unit="percent|db|none"`, `prefix`, `suffix`, `precision`, `repeat="hold|off"`, `action`, `actions` with phases `live`, `commit`, `increase`, and `decrease`, `join`, `arg-type="number|string|json"`, `variant`, `tone`, `disabled`, `readout`, `signal`, and `signals` targets `value`, `label`, and `disabled`.

```html
<nodel-group label="Temperature">
  <nodel-stepper action="SetTemp" signal="Temp" min="16" max="28" step="0.5" suffix="C"></nodel-stepper>
</nodel-group>
```

`nodel-pad` renders a gamepad-style directional pad. Set `center="auto|show|hide|disabled"` and `press-mode="click|momentary"`. A shared `action` sends the direction as `arg`; direction-specific attributes such as `up-action`, `left-action`, or `up-actions="MoveUp:press; Stop:release"` override the shared action. Signal targets are `disabled`, `label`, and `center-disabled`.

```html
<nodel-group label="Navigate">
  <nodel-pad action="Navigate" center="show"></nodel-pad>
</nodel-group>
<nodel-group label="Camera">
  <nodel-pad center="hide" press-mode="momentary" up-actions="TiltUp:press; Stop:release" down-actions="TiltDown:press; Stop:release" left-actions="PanLeft:press; Stop:release" right-actions="PanRight:press; Stop:release"></nodel-pad>
</nodel-group>
```

`nodel-readout` renders a read-only value tile for text, numeric values, status, and simple graphical indicators. Supported `type` values are `text`, `number`, `percent`, `db`, `boolean`, and `duration`. Supported `visual` values are `none`, `bar`, `ring`, and `status`. It supports `min`, `max`, `prefix`, `suffix`, `precision`, `warn`, `danger`, `empty`, `variant`, `tone`, `signal`, and `signals` targets `value`, `label`, `variant`, `suffix`, and `prefix`.

```html
<nodel-group label="Source">
  <nodel-readout signal="Source" value="HDMI 1"></nodel-readout>
</nodel-group>
<nodel-group label="Brightness">
  <nodel-readout type="percent" visual="ring" value="72" variant="warning" tone="outline"></nodel-readout>
</nodel-group>
<nodel-group label="Runtime">
  <nodel-readout type="duration" signal="RuntimeSeconds"></nodel-readout>
</nodel-group>
```

### Edge Ring Readout

`ring-layout` is `compact` by default and preserves the existing compact ring. Set it to `edge` only with `visual="ring"` to render the opt-in SVG edge ring; it is inert for other visuals and for compact rings. In edge mode, `notch-position` defaults to `bottom` and accepts only `bottom`, `left`, `top`, or `right`. `notch-depth` is percentage text, defaults to `15.4167%` (`37 / 240`), falls back to that value when malformed, and clamps valid values to `0%..50%`. `0%` is a full circle. The geometry assumes a straight chord mask and a circular ring.

The bottom geometry starts at the lower-left notch endpoint and fills clockwise through the left, top, and right perimeter to the lower-right endpoint. Named positions rotate the SVG group only: bottom `0deg`, left `90deg`, top `180deg`, and right `270deg`; the formatted HTML value remains upright. Progress at `100%` still leaves the chord gap open.

Edge-ring sizing remains parent-controlled. Do not add a readout size attribute or force a square host: the SVG uniformly inscribes its circle in the largest square available in the allocated host. The centre contains the existing formatted value, including prefixes, suffixes, duration text, empty values, and wrapped long values, with responsive typography bounded to the safe region. The host retains its existing meter name/value semantics; the decorative SVG is `aria-hidden` and does not duplicate the visible value. Compact ring fallback and styling remain unchanged.

For a full-viewport display, these layout concerns are separate. `nodel-page bleed` is an opt-in leaf-page setting that removes page-owned containment; it does not allocate height. `min-height="viewport"` performs the dynamic viewport allocation, and a direct `nodel-control-grid fill` consumes the allocation. Do not add `fill` to `nodel-page`, structural rows/columns, or `nodel-readout`. The physical mask is a visual input to the edge ring only: standard app modals and other overlays remain centred in the nominal viewport and may overlap the physical mask.

`nodel-palette` is a swatch-first simple colour picker. Direct `nodel-button` children become swatches from `color` or colour-like `value`; labels can be shown, hidden, or automatic while remaining accessible. Set `picker="native"` to include a touch-sized native picker and colour-value feedback. The value field has no visual caption and defaults to `value-field="readonly"`, avoiding the on-screen keyboard while remaining focusable and copyable. Use `value-field="editable"` for manual hex, RGB, HSL, or HSV entry, or `value-field="hidden"` to omit the feedback field while retaining the native picker and Select button. Invalid editable values are marked without replacing the last valid colour.

The palette keeps a canonical RGBA colour and converts only its action payload. `format="hex|rgb|hsl|hsv"` defaults to `hex`; for example, the same green selection emits `#00ff00`, `rgb(0, 255, 0)`, `hsl(120, 100%, 50%)`, or `hsv(120, 100%, 100%)`. The reflected selected `value` remains normalized hex so swatches and signals compare consistently.

Add `live` to dispatch throttled custom-picker `input` updates. `live-interval` defaults to `100` ms and clamps to `50..1000`; the final pending value is flushed on picker change or editable-field change, and pending work is cancelled on disconnect. Live input only calls explicit `:live` actions. The final picker value calls explicit `:commit` actions or the implicit `action`/`join` commit. Without `live`, custom values retain the explicit Select behavior, with Enter also available in editable mode. Swatches, dynamic markup, confirmation, `allow-deselect`, and signal state use the same selection path in every output format.

```html
<nodel-group label="LED Colour">
  <nodel-palette action="SetColour" signal="Colour" picker="native" format="hsl" live show-labels="hide">
    <nodel-button value="#ff0000" color="#ff0000">Red</nodel-button>
    <nodel-button value="#00ff00" color="#00ff00">Green</nodel-button>
    <nodel-button value="#0000ff" color="#0000ff">Blue</nodel-button>
  </nodel-palette>
</nodel-group>
```

`nodel-qrcode` renders a square QR code from `value` or a signal-bound value. It keeps the v1 scan-safe defaults: black modules on white, high (`H`) error correction, and a four-module quiet zone. The default `size` is 128 px; values are clamped to 64..1024 px and the symbol remains responsive when its container is narrower. The size includes the quiet zone.

Supported attributes:

- `value`: exact text to encode. Leading and trailing whitespace is preserved.
- `size`: requested square size in pixels. Invalid values use 128; valid values clamp to 64..1024.
- `help`: optional visible caption below the symbol.
- `label`, `aria-label`, and `aria-labelledby`: accessible naming attributes.
- `signal="SignalName[.path]"` as shorthand for `value`.
- `signals="SignalName[.path]:target"` with targets `value`, `help`, and `label`.

The host reflects `data-state="empty|ready|error"` and the normalized `data-size`. Empty values render a white placeholder. Encoding failures clear the symbol, show `QR code unavailable`, and emit a bubbled `nodel-qrcode-error` event with `{ message: 'QR code unavailable', reason: 'encoding-failed' }`; the encoded value is never included in visible text or event details. Signal values use the shared formatter, so structured values encode as their existing JSON string representation.

```html
<nodel-qrcode value="https://example.org" label="Visitor link" help="Scan to open the visitor guide"></nodel-qrcode>
<nodel-qrcode signal="VisitorLink" label="Current visitor link"></nodel-qrcode>
```

The v1 form `qrcode text="..." event="..." height="128"` migrates to `nodel-qrcode value="..." signal="..." size="128"`. V2 intentionally does not accept the v1 attribute aliases.

Faders preserve compound children and place them in a compact rail in source order. The rail has no separate card or border treatment by default; it relies on proximity to keep related status, meter, and button controls visually grouped while allowing each child component to keep its own signal/action behavior. The rail defaults to bottom/end alignment; set `compound-align="top"`, `compound-align="center"`, or `compound-align="bottom"` when a vertical fader needs different placement.

`variant` controls the fader fill colour. `tone` adjusts fader rail/fill emphasis; use `nodel-group` when the fader needs a visible card or panel surface.

The fader readout is rendered inside the track by default. On vertical faders it sits near the top when the value is low and near the bottom when the value is high so it stays away from the thumb.

`visual="mixer"` opts into a mixer-style cap and places the value below the track in either orientation. The default visual keeps the round thumb; its `readout-position="auto"` readout stays in the track opposite the thumb, while `readout-position="below"` moves it below the control. `readout="hide"` hides the visible value in either visual without removing the slider's accessible value.

| `visual` | `readout-position="auto"` (default) | `readout-position="below"` |
| --- | --- | --- |
| `default` (or omitted) | Round thumb; in-track value opposite the thumb | Round thumb; fixed value below |
| `mixer` | Mixer cap; fixed value below | Mixer cap; fixed value below |

The mixer visual supports both `orientation="vertical"` and `orientation="horizontal"`; horizontal orientation swaps the cap and slot axes while retaining the same below-track readout. Invalid `visual` and `readout-position` values fall back to `default` and `auto` respectively.

Vertical faders keep their current preferred and minimum intrinsic sizing whether or not increment buttons are shown. When their parent provides extra height, an unconfigured track grows to fill it; hidden increment buttons still contribute their slots and gaps to the preferred size so simple faders align with nudged faders. `--nodel-fader-length` and `--nodel-fader-length-no-increment` request fixed track lengths, with the existing 8rem minimum still enforced, so an explicit value can leave whitespace in a taller parent. The parent must provide the extra height; an auto-height parent still sizes from the fader's intrinsic dimensions.

```html
<nodel-control-grid columns="2">
  <nodel-group label="Volume" surface="none">
    <nodel-fader action="SetVolume" signal="Volume" nudge="5">
      <nodel-meter signal="Level" peak="hold" label="Output level"></nodel-meter>
      <nodel-status-indicator signal="Muted" label="Mute state" tone="warning"></nodel-status-indicator>
      <nodel-button action="Mute" variant="warning" tone="soft">Mute</nodel-button>
    </nodel-fader>
  </nodel-group>
  <nodel-control-grid columns="1">
    <nodel-button>Speech</nodel-button>
    <nodel-button>Music</nodel-button>
  </nodel-control-grid>
</nodel-control-grid>
```

Supported `nodel-button` attributes:

- `variant="default|primary|success|info|warning|danger|ghost|link"`
- `tone="solid|soft|outline"`
- `layout="inline|stack"`
- `size="auto|sm|md|lg"`
- `action="ActionName"`
- `actions="ActionName:phase; OtherAction:phase"` with phases `click`, `press`, and `release`
- `join="Name"` as shorthand for `action="Name" signal="Name"`
- `arg="value"`
- `arg-type="string|number|boolean|json"`
- `disabled`
- `active`
- `active-value="value"`
- `confirm`, `confirm-title`, `confirm-text`, `confirm-label`, `cancel-label`, `confirm-tone`, `confirm-mode`, `confirm-code-signal`
- `signal="SignalName"`
- `signals="SignalName:target"`

`disabled` and `active` are state attributes. They can be set statically, but custom node pages usually let local Nodel signals drive them so the UI follows runtime state.

`variant` chooses the semantic colour or special treatment, while `tone` chooses the visual weight. `tone="solid"` is the default filled treatment. Use `tone="soft"` for lower-emphasis semantic actions and `tone="outline"` when a button needs a stronger border without a filled background.

`size="auto"` is the default and uses the surrounding context. Standalone and direct control-grid buttons keep the 56px touch size. Buttons inside a `nodel-fader` compound rail default to a compact 36px height matching the fader nudge buttons. Use `size="sm"`, `size="md"`, or `size="lg"` to explicitly select the consistent 36/44/56px ladder.

```html
<nodel-control-grid columns="2" md="4">
  <nodel-button variant="primary">Save</nodel-button>
  <nodel-button variant="success" tone="soft">Ready</nodel-button>
  <nodel-button variant="warning" tone="outline">Review</nodel-button>
  <nodel-button variant="danger" tone="soft">Delete</nodel-button>
</nodel-control-grid>
```

Signal targets:

- `active` is the shorthand `signal` target. It normally compares the signal value with `arg`. Use `active-value` only when the signal value that means active differs from the action argument. Without either value, truthy active text such as `on`, `true`, or `1` marks the button active.
- `label` updates the button label.
- `disabled` toggles disabled state from truthy/falsey text.

`signal` and `signals` use the same parser. Either may contain one binding or a `;`/`,` separated list. Bindings are `SignalName:target`, and can extract nested event argument properties before formatting with `SignalName.path:target`. Shorthand `signal="SignalName.path"` sends the extracted value to the component's default target. Missing paths resolve to an empty value. Escape literal dots in event names or property keys with `\.`, such as `signal="Device\.Status.message"`. Repeated boolean targets default to last-event-wins for v1 compatibility. Use `target(any)` for OR aggregation or `target(all)` for AND aggregation, such as `signals="ShowRunning:active(any); Override:active(any)"`.

For local events, point aliases match when their Java `SimpleName` matching keys are the same and nonempty; otherwise only the exact alias string matches. For example, `Device Status.RoomTemp:value` matches alias `DeviceStatus` while the property key `RoomTemp` remains exact and case-sensitive. Compact and spaced aliases such as `DeviceTemp` and `Device Temp` match by the same rule. This alias matching does not apply to remote events or local actions, and does not change payloads or action names. Previously dormant bindings with a Java-equivalent authored alias can now receive local event updates.

### Conditional Visibility

Every `nodel-*` component supports `visibility="SignalName"`. Object paths use the normal signal syntax, such as `visibility="Panel.mode"`. Without an exact-value attribute, `visible`, `true`, and `1` show the component, while `hidden`, `false`, and `0` hide it. Other values leave the current visibility unchanged.

Use `visible-value` for one exact scalar value or `visible-values` for a semicolon-separated list. Matching is trimmed on the authored attribute and case-sensitive; signal strings themselves are not trimmed. Numbers, booleans, and big integers compare using their normal text form. Missing paths, `null`, objects, and arrays do not match. Exact-value components start hidden until a matching signal arrives.

```html
<nodel-row visibility="Panel.mode" visible-value="Presentation">
  <nodel-column>
    <nodel-text>Presentation controls</nodel-text>
  </nodel-column>
</nodel-row>

<nodel-row visibility="Panel.mode" visible-values="Presentation; Preview">
  <nodel-column>
    <nodel-text>Presentation or preview controls</nodel-text>
  </nodel-column>
</nodel-row>
```

For several signals, bind the `visibility` target explicitly. `visibility(any)` shows when at least one binding matches; `visibility(all)` shows only after every binding has emitted and every value matches. Without an aggregation mode, the latest matching signal event wins.

```html
<nodel-row
  signals="Primary.mode:visibility(any); Backup.mode:visibility(any)"
  visible-values="Presentation; Preview">
  <nodel-column>
    <nodel-text>At least one system is presenting or previewing.</nodel-text>
  </nodel-column>
</nodel-row>
```

```html
<nodel-text signal="Status.message">Waiting</nodel-text>
<nodel-group label="Level">
  <nodel-readout signals="Status.level:value; Status.unit:suffix"></nodel-readout>
</nodel-group>
<!-- Future status-card style components can bind structured status values explicitly. -->
<nodel-status signals="Status.level:level; Status.message:message"></nodel-status>
```

`action` and `actions` also use the same parser. Entries are `ActionName` or `ActionName:phase`. Use `actions` for multiple entries. Momentary buttons are inferred when a `press` or `release` phase is present.

```html
<nodel-button action="SetSource" arg="Chromecast" signal="Source">
  Chromecast
</nodel-button>

<nodel-button action="StartShow" signals="ShowRunning:active; ControlsLocked:disabled">
  Start Show
</nodel-button>

<nodel-button join="Mute" confirm-text="Mute this zone?">
  Mute
</nodel-button>

<nodel-button actions="VolumeUp:press; VolumeStop:release">
  Volume Up
</nodel-button>

<nodel-button actions="PrepareShow; StartShow" signals="Ready:active(all); Unlocked:active(all)">
  Start Show
</nodel-button>

<nodel-button action="SetSource" arg="HDMI1" signal="Source">
  <nodel-icon name="image"></nodel-icon>
  HDMI 1
  <nodel-status-indicator signal="HDMI1Present" label="HDMI 1 signal present"></nodel-status-indicator>
</nodel-button>

<nodel-button action="SetSource" arg="HDMI1" signal="Source" layout="stack">
  <nodel-icon name="image" size="lg"></nodel-icon>
  <nodel-text tone="default" size="lg">HDMI 1</nodel-text>
  <nodel-text tone="muted" size="xs">Projector</nodel-text>
  </nodel-button>
```

`nodel-image` supports:

- `src`
- `alt`
- `label`
- `fit="contain|cover"`
- `shape="none|rounded|circle"`
- `size="auto|sm|md|lg|xl"`
- `signal="SignalName"` as shorthand for `src`
- `signals="SignalName:target"` with targets `src`, `alt`, and `label`

`size="auto"` is the default. Standalone images use the available tile space naturally; explicit sizes constrain the media. Inline button images default compact and use the same explicit size values when set. Use `nodel-group` for visible captions, card/panel surfaces, and padding around standalone images.

Inside an active `nodel-app` route, `nodel-image` renders native media only while its containing page is active. While a page is inactive, the host keeps current `src`, `alt`, `label`, `data-fit`, `data-shape`, `data-size`, and `data-source-state` while replacing native media with the placeholder shell. Signal updates remain subscribed and retained in attributes, and reactivation renders from the latest safe source.

Images outside `nodel-page`, and images in visible standalone pages outside `nodel-app`, continue to render immediately. An explicitly hidden standalone page suppresses native media until it is shown. This contract documents native media attachment only; it does not promise reduced authored DOM payload size or immediate release of browser cache or decoded image memory.

`nodel-icon` supports:

- `name`
- `family`: an identifier declared by the installed `v2/nodel-icons.json` manifest.
- `style`: a style declared for the effective family by that manifest.
- `label`
- `alt`
- `tone="default|muted|accent|success|info|warning|danger"`
- `size="auto|sm|md|lg|xl"`
- `signal="SignalName"` as shorthand for `name`
- `signals="SignalName:target"` with targets `name`, `family`, `style`, `alt`, `label`, and `tone`

`family` defaults to `classic`. Omit `style` to use the selected family's manifest default, normally `solid` for Classic and `brands` for Brands in the public Free profile. Family and style are not a universal hard-coded enum: completion and runtime availability come from the installed `v2/nodel-icons.json`, so a local profile may expose additional combinations. The manifest also declares the searchable catalogue and shard paths; it is the availability authority for authored pages.

`name` accepts canonical unprefixed names from the installed Font Awesome catalogue and these preserved authored Nodel compatibility aliases: `action` -> `person-running`, `arrow` -> `arrow-right`, `event` -> `traffic-light`, `mute` -> `volume-xmark`, `power` -> `power-off`, `info` -> `circle-info`, `warning` -> `triangle-exclamation`, `success` -> `circle-check`, and `volume` -> `volume-high`. The runtime canonicalizes those aliases before selecting the family/style shard, so they remain valid authored values. Use `mdi:canonical-name` to select Material Design Icons (for example, `mdi:lightbulb` or `mdi:lightbulb-outline`); the exact lowercase `mdi:` namespace wins over `family` and `style`, which remain present but are ignored for that name. Unprefixed names continue to mean Font Awesome/Nodel aliases only, with no cross-library fallback. MDI aliases and tags help search but are not runtime names: editor completion can find `mdi:lightbulb` from its aliases `bulb` or `idea`, but author the canonical name. Font Awesome official legacy aliases are likewise search-only: completion offers the canonical replacement, but directly authoring an official alias is not preserved and falls back. Use `nodel-group` when visible text or passive card/panel surfaces should appear with a standalone icon. Use `label` or `alt` when the icon needs an accessible name without visible text. `size="auto"` uses the default standalone or inline icon size. Set `sm`, `md`, `lg`, or `xl` when a specific icon scale is required. `tone` colours the glyph itself; it does not create a media tile surface.

The component keeps the existing image fallback for an unknown name, unavailable family/style combination, failed request, or malformed local artifact. `data-icon-state` is `loading`, `ready`, or `fallback`; fallback does not create a toast or a new public error event. Catalogue and shard requests are same-origin, manifest-declared, lazy, and cached. Icons in inactive `nodel-page` routes defer loading until the page becomes active. This is local artifact loading, not a Font Awesome CDN or Kit request.

```html
<nodel-group label="Logo" surface="card">
  <nodel-image src="./v2/img/logo.png" fit="contain" shape="rounded" size="lg"></nodel-image>
</nodel-group>

<nodel-group label="Info" surface="panel" padding="compact">
  <nodel-icon name="info" tone="info" size="lg"></nodel-icon>
</nodel-group>

<!-- Public Free profile: canonical names, plus a preserved Nodel alias. -->
<nodel-icon name="tv" alt="Television"></nodel-icon>
<nodel-icon name="address-book" family="classic" style="regular"></nodel-icon>
<nodel-icon name="github" family="brands"></nodel-icon>
<nodel-icon name="power" alt="Power"></nodel-icon>
```

Static attributes are appropriate when an icon's family and style are fixed. Use the shorthand `signal` for a changing icon name, or `signals` when family/style also change:

```html
<nodel-icon signal="IconName" label="Source icon"></nodel-icon>
<nodel-icon signals="IconName:name; IconFamily:family; IconStyle:style" label="Source icon"></nodel-icon>
```

The public pre-built distribution is Free-only and includes Classic Solid, Classic Regular, Brands, and 7,205 non-brand MDI icons from `@mdi/svg@7.4.47`; the 242 upstream entries tagged exactly `Brand / Logo` are excluded. The licensed local Pro profile includes the same 7,205 MDI names and exclusion set alongside its licensed Font Awesome profile. The complete definitions are loaded from the installed `v2/nodel-icons.json` manifest, with manifest defaults governing any synchronously available core/control bootstrap icons. MDI variants such as `lightbulb-outline` are complete canonical names, not styles. Do not assume every Font Awesome family or style is available in every installation; inspect the installed manifest or use editor completion. The public `components.html` catalogue demonstrates only public Free/MDI icons and contains no Pro markup. Preserve and distribute the upstream notices and attribution that accompany the release; consult the pinned upstream package's licence files and project third-party notices rather than inferring permission for excluded marks from the general MDI licence.

```html
<nodel-icon name="mdi:lightbulb" alt="Lighting"></nodel-icon>

<nodel-button aria-label="Lighting">
  <nodel-icon name="mdi:lightbulb" size="md"></nodel-icon>
</nodel-button>

<!-- A single name signal may switch between unprefixed FA and namespaced MDI. -->
<nodel-icon signal="EquipmentIcon" label="Equipment status"></nodel-icon>
```

Like Font Awesome, MDI glyphs use same-origin, manifest-declared assets and the same lazy loading, accessible-name precedence, placeholder, and fallback behavior. Unknown or excluded names and unknown namespaces fall back; the existing FA image glyph remains a placeholder, not a cross-library substitution. Schema-2 icon assets and their runtime must be deployed as one complete `v2/` set; never mix old schema-1 icon assets with the new runtime. The component-contract artifact retains its independent existing schema.

### Pro-Local Icons

Licensed operators can build a separate local profile without changing the public dependency graph or `dist/`:

```sh
NODEL_FONTAWESOME_PRO_DIR=/path/to/extracted/fontawesome-pro npm run build:pro:preview
```

Alternatively, an exact-version token bootstrap can be used in an isolated child process. Keep the token out of shell history and logs:

```sh
read -s -p "Font Awesome Pro token: " FONTAWESOME_PACKAGE_TOKEN
export FONTAWESOME_PACKAGE_TOKEN
npm run build:pro:preview -- --version 7.3.1
```

The two source modes are mutually exclusive. The directory must be an extracted all-inclusive package, not a repository. The token mode installs `@fortawesome/fontawesome-pro` into ignored `build/pro-workspace/`, uses a temporary private npm configuration, deletes credentials afterward, and writes deployable files only to `build/pro-dist/`; its separate bundle report is `build/pro-reports/bundle-graph.json`. Versions must be exact SemVer values in the same supported Font Awesome major as the public packages; the default is the exact public version. Pro+ Kit-only packs, uploaded custom icons, arbitrary transforms/animations, masks, and new duotone colour attributes are outside this component contract.

The Pro adapter reads installed family/style directories and records exact source versions in its `pro-local` manifest. A Pro-local build is not a public release source, does not overwrite `dist/`, and is not covered by the public Free bundle maximum. The local license holder is responsible for licensing, storage, deployment, and redistribution of that output.

`nodel-status` renders a stateful status block for equipment, areas, services, or other runtime health/state summaries. It is intentionally separate from `nodel-group`: use `nodel-group` for passive labelled surfaces, and `nodel-status` when the surrounding block itself represents a status. It preserves arbitrary child content such as buttons, images, text, and nested grids.

Supported attributes:

- `label`: visible status title and group accessible label.
- `signal="SignalName"` as shorthand for `value`.
- `signals="SignalName:target"` with targets `value`, `state`, `level`, `message`, and `label`.
- `value`: raw status value used for state inference and auto message text.
- `state="unknown|success|info|warning|danger|muted"`, or one of the same recognized aliases used by `value`, such as `ready`, `offline`, or `fault`.
- `level`: v1-style numeric level parsed from an integer prefix. `0` is success, `1` is warning, `2`-`4` are danger, and `5` is info; other parsed values are unknown.
- `message`: explicit visible status message.
- `state-map="value:state; other:state"`: case-insensitive exact value mapping for local state words.
- `surface="card|panel|none"`: group-like surface. Defaults to `card`.
- `padding="default|compact|none"`: group-like interior padding. Defaults to `default`.
- `tone="soft|outline|solid"`: status emphasis. Defaults to `soft`.

State inference is conservative. Obvious values such as `ready`, `online`, `ok`, `true`, and `1` map to `success`; `offline`, `inactive`, `false`, and `0` map to `muted`; `warning` maps to `warning`; `fault`, `error`, and `alarm` map to `danger`; unmatched values remain `unknown`. Use `state-map` for local semantics such as `standby`.

The logical states are `unknown`, `muted`, `danger`, `warning`, `info`, and `success`. The visual status scale uses five vertical pills arranged horizontally for `muted`, `danger`, `warning`, `info`, and `success`, with `success` as the rightmost green OK position; `unknown` leaves the scale inactive.

```html
<nodel-status label="Projector" signal="ProjectorState">
  <nodel-button action="ProjectorPowerCycle">Power cycle</nodel-button>
</nodel-status>

<nodel-status
  label="Amplifier"
  signal="AmpMode"
  state-map="standby:muted; warming:info; ready:success; protect:danger">
  <nodel-readout signal="AmpTemp" suffix="C"></nodel-readout>
</nodel-status>

<nodel-status
  label="Network"
  signals="NetworkStatus.level:level; NetworkStatus.message:message">
  <nodel-button action="RestartNetwork">Restart</nodel-button>
</nodel-status>
```

Whole `signal` values that are JSON objects with v1-style `level` and optional `message` fields are also understood, but explicit path bindings are preferred for structured status values.

Navigation is composed explicitly inside the status body. Do not make the entire status card clickable because it may also contain buttons, toggles, or nested links:

```html
<nodel-status label="Projector" signal="ProjectorStatus">
  <nodel-link href="#Details">Details</nodel-link>
  <nodel-link node="Projector Controller">Open controller</nodel-link>
  <nodel-button action="ResetProjector">Reset</nodel-button>
</nodel-status>
```

When migrating V1 `status page="Details"`, replace it with an explicit `<nodel-link href="#Details">` child. Use `node` or `event-binding` on that child for remote navigation; no parent status inference occurs.

`nodel-status-indicator` supports:

- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with targets `value` and `label`
- `value`
- `on-value`
- `off-value`
- `partial-on-value`
- `partial-off-value`
- `tone="success|info|warning|danger"`
- `off-tone="off|muted"`
- `partial-tone="success|info|warning|danger"` (defaults to `warning`)
- `show-state-label`
- `on-label`, `off-label`, `partial-on-label`, and `partial-off-label`
- `label`

Status indicators remain dot-only by default. Truthy values such as `true`, `1`, `on`, `active`, `present`, `available`, or `signal` turn them on. Falsey values such as `false`, `0`, `off`, `inactive`, `absent`, or an empty value turn them off. State precedence is exact partial-on/partial-off values, exact on/off values, then truthy/falsey inference. Add `show-state-label` for visible state text while keeping `label` as the component's accessible name.

## Collapsible Sections

Use `nodel-collapse` for reusable collapsible panels. It is closed by default, matching the v1 editor section behavior. Add `open` when a section should start expanded. Add `preview` for fallback summary text while collapsed.

```html
<nodel-collapse label="Recipe">
  <nodel-editor></nodel-editor>
</nodel-collapse>

<nodel-collapse label="Diagnostics" preview="Loading diagnostics" open>
  <nodel-diagnostics></nodel-diagnostics>
</nodel-collapse>
```

Supported attributes:

- `label="..."`
- `open`
- `preview="..."`

Behavior:

- Uses native disclosure semantics for keyboard and accessibility behavior.
- Reflects user toggles to the host `open` attribute.
- Dispatches `nodel-collapse-toggle` with `{ open: boolean }` when toggled.
- Shows static `preview` text while collapsed when provided.
- Updates its preview from descendant `nodel-collapse-preview` events with `{ text: string }` detail.
- Keeps child content connected while collapsed so nested components retain their normal lifecycle.

## Toolkit

`nodel-toolkit` fetches the host `/REST/toolkit` endpoint and renders the scripting toolkit reference in a read-only CodeMirror view. The default UI exposes it on the standalone `toolkit.html` page rather than inside each node page.

Components that support collapse previews should emit plain-text `nodel-collapse-preview` events for meaningful state changes. Keep preview text short and never depend on a direct import or reference to `nodel-collapse`.

## Host Diagnostics

The standard host Diagnostics page uses three core components. They use absolute host REST endpoints and are intended for host-level pages such as `nodes.html`, not node-relative custom control pages.

- `nodel-diagnostics` reads `/REST/diagnostics` and renders the current host diagnostic values.
- `nodel-host-log` polls `/REST/logs` while visible, keeps the newest 200 entries, and follows new output when the viewer is already at the bottom. By default it emits a bubbling `nodel-collapse-preview` event with the latest retained entry (`time level: message`) for a parent `nodel-collapse`. The summary distinguishes initial loading, confirmed empty, paused polling, and unavailable polling; it updates as entries arrive even while the disclosure is closed. Set `collapse-preview="none"` to disable previews (and clear a dynamic preview already published); `collapse-preview="last-line"` explicitly enables them. Messages are normalized to one line and rendered as plain text.
- `nodel-diagnostic-charts` reads `/REST/diagnostics/measurements` and renders selectable measurement histories.

```html
<nodel-title level="1">Diagnostics</nodel-title>
<nodel-diagnostics></nodel-diagnostics>
<nodel-collapse label="Host log">
  <nodel-host-log></nodel-host-log>
</nodel-collapse>
<nodel-collapse label="Charts">
  <nodel-diagnostic-charts></nodel-diagnostic-charts>
</nodel-collapse>
```

## Text

Use `nodel-title` for visible page and section headings. `nodel-page title="..."` controls navigation labels only; it does not render a visible heading.

```html
<nodel-title level="1">Node Overview</nodel-title>
<nodel-title level="2" tone="accent" signal="SectionTitle">Waiting for title</nodel-title>
```

Supported `nodel-title` attributes:

- `level="1|2|3"`
- `tone="default|muted|accent"`
- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with target `value`

Use `nodel-text` for ordinary body text. It applies the default muted body styling so override pages do not need to repeat Tailwind utility classes.

```html
<nodel-text>
  Core pages can be overridden with plain HTML using the provided web components.
</nodel-text>
```

Supported attributes:

- `tone="muted|default|accent|success|info|warning|danger"`
- `size="xs|sm|md|lg|xl"`
- `surface="none|card"`
- `signal="SignalName"` as shorthand for `value`
- `signals="SignalName:target"` with target `value`

Use `surface="card"` for bordered/padded callouts.

## Signal-Driven Markdown

`nodel-markdown` safely replaces V1 `<panel event="...">` content. It uses the shared sanitized Markdown renderer rather than inserting untrusted runtime HTML.

```html
<nodel-markdown value="## Instructions"></nodel-markdown>
<nodel-markdown signal="OperatorInstructions" max-height="md"></nodel-markdown>
```

- `signal` and `signals` target `value` by default.
- `max-height` accepts only `none`, `sm`, `md`, `lg`, or `screen`; constrained modes use an internal overflow region.
- Empty, loading, and source-error states remain plain text.
- Scripts, event-handler attributes, unsafe URL schemes, and unsupported elements are removed. New-window links receive `noopener noreferrer`.

## Clock

`nodel-clock` formats an explicit `value` or signal update with `Intl.DateTimeFormat`:

```html
<nodel-clock signal="PresentationTime" format="time"></nodel-clock>
<nodel-clock signals="Schedule.start:value" format="datetime" hour12="false" time-zone="UTC"></nodel-clock>
```

- `format="time|date|datetime"` defaults to `time`.
- `hour12="auto|true|false"` defaults to `auto`.
- `time-zone` accepts an optional IANA time-zone name.
- Invalid scalar values are displayed as their original text.
- The component changes only when `value` or its explicit signal changes. It does not create an autonomous ticking clock.
- Signal aliases named `Clock` are not globally special.

For precise styling overrides, set CSS custom properties on the host:

```html
<nodel-text style="--nodel-text-color: #d97706; --nodel-text-padding: 1rem;">
  Custom text.
</nodel-text>
```

Tailwind utilities in user-authored override pages are not guaranteed to exist in the built CSS unless they are part of the build scan or a safelist. Prefer the shared styling classes above for common UI elements in user-authored pages.

## Description

`nodel-description` renders the current node description from relative `REST/` as markdown. It is intended for node pages such as `nodel.html` and hides itself when the node has no description.

```html
<nodel-description></nodel-description>
```

Behavior:

- Reads `desc` from relative `REST/`, matching the v1 node description source.
- Renders markdown into sanitized HTML.
- Starts collapsed by default with a short preview.
- Shows a fade at the bottom and a `Show more` button only when the rendered description is longer than the collapsed preview.
- Toggles to `Show less` when expanded and reflects the expanded state to the `open` attribute.

Supported attributes:

- `collapsed-height="8rem"`
- `open`

The collapsed height can also be overridden with CSS:

```html
<nodel-description style="--nodel-description-collapsed-height: 10rem;"></nodel-description>
```

## Node Lists

`nodel-node-list` renders local or network-wide nodes.

```html
<nodel-node-list></nodel-node-list>
<nodel-node-list scope="network" query-param="filter"></nodel-node-list>
```

Supported attributes:

- `scope="local|network"`
- `poll-interval="2000"`
- `page-size="20"`
- `query-param="filter"` to read the first matching URL query value into the initial filter

Behavior:

- Local scope reads `/REST` and uses `info.nodes`.
- Network scope reads `/REST/nodeURLs`.
- Filters are live and case-insensitive.
- Query-prefilled filters are URL-decoded once; later manual edits are not overwritten by polling or unrelated attribute changes.
- Both scopes show the count below the filter and page-size controls. The default local scope shows names only in its rows and includes the page host (including a non-default port) in the count. Network count text remains “N nodes”.
- Network rows use the familiar host identicon as decoration on the left of stacked node-name and host text at every width. Long unspaced text can wrap without horizontal overflow. The identicon does not repeat the host in the accessible name.
- The directory is flat on the page canvas, not the shared bordered `.nodel-list` surface. The full-width row target is at least 44px with vertically centered content; a single divider appears only between rows. On fine hover-capable desktop pointers, navigable names have no underline at rest and underline when any part of their row is hovered or the row receives keyboard `:focus-visible`. Touch and no-hover devices retain the resting underline. Network host/address text is never underlined, and keyboard focus keeps its visible row outline.
- After a failed probe, the network row shows a broken-link glyph with an “Unreachable” tooltip and text alternative, including in forced colours. The decorative identicon is dimmed, while the safe URL remains clickable and text keeps readable contrast (the anchor itself is never faded). Unknown and reachable rows are unchanged. No status word is shown in the row. A non-navigable row has a muted, non-underlined name and a disabled cursor, with no link hover or pressed fill.
- Both flat directory row targets have 8px inline breathing room around their content and use the shared 5px `rounded-control` radius for hover, focus and responding feedback. Dividers between rows remain straight; responsive long names and host labels wrap without horizontal overflow.
- Background polls and host probes update retained rows without replacing their links, and do not clear a known probe state while a recheck is pending. Rows intentionally removed from the visible results do not retain focus or pass it to another node.

## Add Node

`nodel-add-node` provides the locals page add-node flow.

```html
<nodel-add-node></nodel-add-node>
```

Supported attributes:

- `redirect="true|false"` (defaults to `true`)
- `recipes="true|false"`
- `duplicate="true|false"`

Behavior:

- Validates the node name.
- Searches recipes from `/REST/recipes/list`.
- Searches existing nodes from `/REST/nodeURLs`.
- Creates from a recipe path or duplicates an existing node.
- Waits for the new node to become available before redirecting.
- Renders recipe and existing-node suggestions as an overlay popover below the template field.
- Closes with Cancel, by clicking outside the Add node button or panel, or with Escape. Escape first dismisses open suggestions and then closes the panel.
- Dispatches `nodel-node-created` after success and `nodel-add-node-error` after failure.

The add-node panel is intentionally native HTML and does not depend on Bootstrap.

## Node Activity

`nodel-description`, `nodel-console`, `nodel-log`, and `nodel-editor` are intended for node pages such as `nodel.html`. They use relative REST paths, so they should be rendered from a node context like `/nodes/<node>/nodel.html` or a custom node page.

```html
<nodel-page title="Activity">
  <nodel-row>
    <nodel-column>
      <nodel-description></nodel-description>
    </nodel-column>
  </nodel-row>
  <nodel-row>
    <nodel-column>
      <nodel-collapse label="Console" preview="No console output yet" open>
        <nodel-console collapse-preview="last-line"></nodel-console>
      </nodel-collapse>
    </nodel-column>
  </nodel-row>
  <nodel-row>
    <nodel-column>
      <nodel-collapse label="Recipe">
        <nodel-editor></nodel-editor>
      </nodel-collapse>
    </nodel-column>
  </nodel-row>
  <nodel-row>
    <nodel-column>
      <nodel-text><b>Actions &amp; Signals</b></nodel-text>
      <nodel-actsig></nodel-actsig>
    </nodel-column>
  </nodel-row>
  <nodel-row>
    <nodel-column>
      <nodel-text><b>Log</b></nodel-text>
      <nodel-log></nodel-log>
    </nodel-column>
  </nodel-row>
</nodel-page>
```

`nodel-console` behavior:

- Reads console output from relative `REST/console`.
- Keeps the newest 200 console entries.
- Always renders the Java Nodel console command input and posts entered commands to relative `REST/exec` as `{ "code": "..." }`.
- Supports Enter to submit and Up/Down to move through local command history.
- Pauses polling while its page or browser tab is hidden.
- Set `collapse-preview="last-line"` to emit the newest console line through `nodel-collapse-preview` for a parent `nodel-collapse`.

`nodel-log` behavior:

- Reads activity history/live updates from the current node WebSocket.
- Falls back to relative `REST/activity` polling when the WebSocket is unavailable.
- Coalesces rapid live activity by source/type/alias before rendering.
- Provides filter, Hold, and row-limit controls.
- Pauses streaming/polling while its page or browser tab is hidden.
- Uses compact base icons with overlaid arrow badges for remote actions/signals and link badges for action/event binding status entries.
- Preserves the local/remote activity colour mapping, keeps unbound activity muted, and uses a traffic-light fallback for incomplete entries.
- Exposes each icon’s meaning through a tooltip and accessible label without adding a visible legend.

`nodel-actsig` behavior:

- Reads current-node actions from relative `REST/actions` and signals from relative `REST/events`.
- Does not poll definitions. Previously unseen local action or event activity triggers complete snapshots from both endpoints, compared and applied atomically; restart uses the same non-initial refresh path.
- Keeps existing controls usable while a snapshot refresh is pending or fails, and leaves the UI unchanged when the snapshots are equal.
- Silent additions, removals, and same-name schema changes wait for later unknown activity, activity history/reconnect, or restart to be discovered.
- Pairs actions and signals by matching name, groups them by metadata `group`, and sorts by metadata `order`, matching v1 behavior.
- Builds form controls from each action/signal JSON schema using JsViews live bindings.
- Posts action payloads to relative `REST/actions/<name>/call` and signal override payloads to relative `REST/events/<name>/emit`.
- Provides a low-emphasis icon-only copy control for each action or signal that copies the exact technical name; it remains available for read-only signals when override mode is off.
- Uses the local log colours for action and signal type icons and briefly pulses the matching icon when local activity arrives, without glowing the whole card.
- Keeps signals read-only by default; enable `Override signals` in the component to emit signal values manually.
- Lazily materializes grouped schema forms when a section is expanded and caches hidden activity updates until forms are visible.

`nodel-params` behavior:

- Reads current-node parameter schema from relative `REST/params/schema` and values from relative `REST/params`.
- Builds form controls from the parameter JSON schema using the shared schema form helpers.
- Posts raw parameter payloads to relative `REST/params/save`, matching v1 parameter save behavior.
- Supports nested objects and array add/remove/reorder controls through the shared schema form runtime.

`nodel-bindings` behavior:

- Reads current-node remote binding schema from relative `REST/remote/schema` and values from relative `REST/remote`.
- Renders action and event bindings as grouped rows with status, target node, target action/event, and suggestion state.
- Separates saved binding status from the editable draft. `Unset` means the saved node or action/event target is missing; a complete binding starts `Unknown` until runtime evidence is available. `Wired` and `Unwired` describe last-known runtime state, not validation of an unsaved edit or proof that the destination's web UI is reachable.
- Uses compact controls and an `Open node` shortcut icon inside each node field, without adding another line to binding rows. The keyboard-accessible link follows the displayed node name, including unsaved values. Exact-name discovery prefers a safe same-origin address and falls back to the dedicated Network page prefiltered for that name. Navigation never saves a draft.
- Uses `/REST/nodeURLs` for node lookup and target-node `REST/actions` or `REST/events` for action/event lookup.
- Supports selected-row bulk node assignment, fuzzy match suggestions, and applying high/medium confidence suggestions.
- Text search and saved-status filters define the working set. `Select all` / `Select filtered` replaces selection; `Select Unset` replaces it with rows whose saved status is Unset in that working set. Runtime `Unwired` remains a separate saved-status filter and can be selected with `Select filtered`. Individual checkboxes add/remove rows. Applying filters deselects excluded rows without discarding edits, and clearing filters does not restore old selections.
- Keeps result membership stable during editing, saving, and live status updates. `Refresh results` reapplies the current filters locally; it does not reload configuration from the node. A notice identifies when the current values would produce a different result set.
- Opens matching Actions/Events disclosures when a filter is applied, without moving focus or scrolling. Manual collapse remains available and does not change selection. Clearing all filters restores earlier expansion preferences, respecting manual toggles made during filtering.
- Shows changed-row counts, including edits outside the working set. `Save changes` saves all pending changes, not just selected or filtered rows. Successful saves advance the local baseline; failures retain the draft. `Revert changes` confirms and restores the last successful load/save baseline for all rows, including hidden ones, without reloading or writing configuration.
- Validation errors remain discoverable outside the working set through a global summary. `Show invalid bindings` clears filters, opens affected sections, and focuses the first invalid control. Unset or partial bindings are not themselves validation errors.
- Preserves dirty drafts automatically during node-restart refresh using the shared `dirty-preserved` outcome; clean bindings reload normally. A retained draft is not reconciled with server changes, local Revert still restores only the retained baseline, and ordinary Save remains an unconditional backend write. This does not provide browser-reload persistence or cross-client conflict detection, and does not alter the editor's file-specific conflict safeguards.
- Posts raw remote binding payloads to relative `REST/remote/save`, matching the v1 backend shape.
- Empty, node-only, target-only, and complete binding rows are valid to save; incomplete saved rows remain inactive and are displayed as Unset. Supplied invalid typed or enum values still block saving, and complete replacement preserves unknown metadata.

`nodel-editor` behavior:

- Lists current node files from relative `REST/files`.
- Selects files from a dropdown rather than a persistent side panel.
- Opens text files from relative `REST/files/contents`.
- Saves `script.py` through relative `REST/script/save`, preserving v1 script behavior.
- Saves other files through relative `REST/files/save`.
- Creates empty text files or uploads local files through the accessible file input or single-file drag and drop. Successfully created or overwritten editable text files automatically open only when the previous document remained clean and unchanged; dirty or newer local buffers remain active.
- Adds binary uploads to the file picker without making them active.
- Stages a selected or dropped file in the add-file form, using its filename as the initial editable path; the file is not saved until the operator activates Upload, and staged work participates in the page-unload guard.
- Rejects multiple dropped files, non-portable new paths, text reads/uploads above 1 MiB, and binary uploads above 8 MiB. Known file sizes are shown in the picker.
- Lists existing non-portable Java/Unix file names with escaped labels and opens bounded text reads read-only. Legacy paths, binary legacy files, and large legacy files remain visible, but browser save, delete, overwrite, and duplication mutations are disabled; no browser download behavior is added.
- Requires explicit shared confirmation before discarding dirty content, overwriting a case-folded existing path, or deleting a file. Overwrite and delete revalidate available metadata/content after confirmation; unverifiable metadata-free binary mutations and case-only script aliases must be managed externally.
- Deletes files through relative `REST/files/delete`; `script.py` and ambiguous case-only script aliases are protected.
- Uses CodeMirror 6 for editing with Python, HTML, XML, JavaScript, strict JSON, CSS, Markdown, Java, Groovy, SQL, and shell highlighting. Unsupported editable extensions remain plain text.
- Keeps newer edits visible and dirty when an older save completes, and performs best-effort modified-time/content conflict checks before unconditional Java Nodel saves.
- Uses theme-aware editor colours for the cursor, selection, matching brackets, active line, search matches, and syntax highlighting.
- Starts at a sensible editor height and supports vertical drag-resize.
- Uses the canonical component contract for HTML/XML element, attribute, enum, action-phase, signal-target, aggregation, class-token, and static page-fragment assistance. Native CodeMirror HTML/XML completion remains responsible for ordinary markup, closing tags, quote handling, and replacement ranges.
- Offers explicit page and complete authored-document scaffolds through `Ctrl/Cmd+Space`; the complete scaffold includes the safe theme bootstrap, stable CSS before module JavaScript, and the standard app/toolbar/page/row/column structure.
- Shows bounded advisory HTML/XML diagnostics for invalid contract literals, binding grammar, link destinations, composition, legacy APIs, and advanced/internal authoring. Diagnostics never look up action or signal names, do not modify the document, and do not block Save.
- Editor assistance does not call action or signal endpoints, infer or index point names, existence-validate names, or report unknown-name diagnostics. Point names remain free-form authored content.
- Keeps completion help and diagnostic counts separate from file-operation, conflict, and restart status.

Language support is loaded only when a matching file is selected. HTML and XML keep their contract adapters and parsers in separate asynchronous chunks. Java and SQL use maintained CodeMirror 6 language packages; Groovy and shell use the legacy-mode package because maintained CodeMirror 6 language packages are not available for those modes.

Supported attributes:

- `default-file="script.py"`

Editor colours can be overridden with CSS custom properties when a page needs a custom palette:

```html
<nodel-editor style="--nodel-editor-cursor: #facc15;"></nodel-editor>
```

These node-page components do not expose imperative public APIs; page authors configure placement through markup and let each component/source manage its own lifecycle.

## Shadow DOM

Default to the simplest implementation that preserves working Tailwind styling and JsViews integration. If a component later needs isolation, document why before adding Shadow DOM.

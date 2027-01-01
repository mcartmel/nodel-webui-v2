# Architecture Guidance

## Scope

`nodel-webui-v2` is the new UI. `nodel-webui-js` is v1 and is reference-only for future work.

Do not modify v1 code for new UI work. Legacy-loader remains the compatibility path for old pages and XML/custom UI content.

## Runtime Contract

The current Java Nodel implementation is the primary backend contract. Representative response and request fixtures are captured in `test/fixtures/java-nodel-api.json` from Java Nodel commit `19756071383d696682688ab436c77c0a1f80c783`. `test/java-nodel-api-contract.test.ts` protects the endpoint paths, HTTP methods, payload envelopes, and representative source-backed response values consumed by this UI. Runtime decoding and rejection of malformed variants are separate boundary-hardening work. Update the fixture provenance and contract tests whenever a Java Nodel API change is intentionally adopted.

Java Nodel's REST dispatcher accepts GET and POST. Some existing state-changing services are exposed through GET-compatible endpoints, so client methods must not be changed based only on general HTTP conventions. Method changes require a matching Java Nodel contract change and integration coverage.

The framework has two supported consumers:

- Core host and node administration pages are built in this repository and later bundled into a Nodel build by a separate integration process.
- User-authored pages are plain static files served by Nodel. They may be created after this project has been built and have no page-specific compilation step.

Both consumers use the same stable `v2/nodel-webui.js` and `v2/nodel-webui.css` files. The adjacent deterministic `v2/nodel-components.json` describes the package's supported authoring contract for external tooling without adding a runtime dependency. A static authored page may declare supported components in its initial markup or insert them later. The runtime must not rely exclusively on Vite knowing every consuming HTML page at build time. Browser coverage for this contract uses `e2e/fixtures/no-build-authored-page.html`, which is deliberately not a Vite input or release page.

The complete `v2/` directory is one indivisible release asset. The stable JavaScript entry may reference hashed chunks, so copying only the stable entry files is unsupported.

### Component Contract Data Flow

Focused modules under `src/component-contract/` provide the typed source of truth. An aggregate feeds the catalogue, editor assistance, reports, and the public deterministic JSON artifact; development middleware and production builds generate the same artifact without a runtime dependency. Schema 1 consumers must remain compatible with additive fields. Golden diffs classify breaking, additive, informational, and operational changes, and the release manifest binds the artifact hash.

### Background Ownership Boundary

`nodel-app` owns the optional viewport backdrop and resolves each background attribute independently across app defaults, the active navigation group, and the active leaf page. Page background attributes are parent-consumed inputs, not a standalone page-painting API, and only the active page chain can affect the app. The colour/image layer is brightness-filtered separately from the transparent neutral pattern layer; content, controls, surfaces, focus, and scrolling are not filtered or moved. Authored image paths are safe-validated and resolved against the authored document base URI, allowing no-build pages to use stable `v2/` assets and adjacent page-relative assets without a page-specific build. `nodel-image` remains an ordinary content-image component and is unrelated to backdrop ownership. The catalogue's local in-memory actions/signals are only a configurator wiring boundary for its preview and are not public background signals; its controls and runtime are not dependencies of ordinary authored pages.

### Catalogue Code Copy Boundary

The Components catalogue loads its private `code-copy` enhancement from `components.html` only. Authored `pre.nodel-catalogue-code` blocks receive one progressive-enhancement Copy control, while generated blocks may provide a private label and disabled-state flag. These hooks and the synchronous before-copy event are catalogue integration details, not public component APIs.

### Shortcut Runtime Boundary

`nodel-shortcut` has one module-global registry and one `window` capture-phase `keydown` listener for the document. Direct-child placement under `nodel-app` is validated at eligibility time, while exact key/modifier matching, visibility opt-outs, duplicate conflict handling, event consumption, and repeat suppression stay in the registry boundary. Multiple apps therefore share one document-global chord namespace.

The component owns declaration validation, payload construction, confirmation, focus restoration, singleflight, ordered `trigger` actions, and submitted/error/conflict events. Shared action and confirmation utilities remain the action-layer boundary; shortcut runtime must not duplicate REST calls or manufacture a hidden button. The component is DOM-free and CSS-hidden, so it contributes no layout or accessibility node. Offline, modal, inert, input, contenteditable, and CodeMirror state are intentionally outside the registry suppression policy; authors own the interaction consequences and discoverability.

### Icon Artifact Data Flow

The public Free generator reads the pinned Free Solid, Regular, and Brands packages plus the pinned `@mdi/svg@7.4.47` source and writes a deterministic schema-2 icon artifact set under `v2/`: the stable `nodel-icons.json` index, a content-hashed searchable catalogue, and bounded content-hashed shards. MDI generation excludes upstream entries tagged exactly `Brand / Logo` (7,205 non-brand entries remain from the pinned metadata). The licensed local Pro profile includes this same MDI source, canonical-name set, and exclusion policy beside its licensed Font Awesome packages; profile choice affects Font Awesome availability, not MDI availability. The index declares each source's library and exact package version, the profile, Font Awesome Nodel aliases, family/style defaults, and every permitted relative path. Runtime code resolves the index from `import.meta.url`, then fetches only same-origin paths declared by that index. Static authored pages are not Vite inputs, so their relative `v2/nodel-webui.js` entry resolves the adjacent `v2/nodel-icons.json` and shards correctly whether the page is at the site root or below a node path.

The Free index is mandatory for development, tests, preview, and public builds. Public validation rejects Pro packages, private registry configuration, non-Free profiles, and unsupported family/style combinations. The artifact schema is version 2; this does not change the separate component-contract schema. Deploy the entire matching `v2/` directory atomically: do not combine schema-1 icon assets with schema-2 runtime code or copy only the stable entry files. Roll back by restoring the complete previous `v2/` directory. Complete icon definitions remain lazy; the stable entry and core synchronous icon boundary stay bounded. A missing or corrupt broad catalogue affects only `nodel-icon` glyphs, which retain their existing image fallback and loading/ready/fallback state.

Licensed local builds use the same artifact schema with profile `pro-local`. The directory source or exact-version token bootstrap is isolated under ignored `build/` paths, uses the supported Font Awesome major, and writes `build/pro-dist/` without reading or replacing `dist/`. Pro-local artifacts cannot enter public release preparation, dependency evidence, or public bundle budgets. The public release budget includes the measured Free icon artifacts as a separately reviewed metric because the complete offline Free catalogue is an intentional size increase.

### Editor Authoring Pipeline

HTML/XML native CodeMirror context and standard completion coexist with Nodel completion. Recommended custom UI appears first, advanced core assistance remains available, and hidden internal entries are omitted from ordinary completion. Static phase, target, class, and navigation hints are supplied from the contract. The editor does not discover REST action or signal points or diagnose point names. Debounced, bounded diagnostics are advisory, nonblocking, and separate from save status.

### Lazy Component Failure Path

The allowlisted loader maintains a single-flight load state. A failure preserves child content and places a bounded adjacent `role="alert"` fallback with Retry and Reload actions beside the unresolved element; it never follows arbitrary URLs or exposes raw errors. A generation-deduplicated app toast reports the failure. After the component definition succeeds and the element upgrades, the loader removes the inline fallback.

### Host Topology Page

The `nodes.html` host navigation order is **Locals → Network → Topology → Diagnostics**. Locals remains the default page; the title-derived `#Topology` route opens the integrated read-only map. The small core `nodel-topology` adapter is registered with the core components and delegates page visibility and session ownership to the topology host. Its registration does not eagerly load map markup, map-specific CSS, the renderer, storage, discovery, or refresh. On first owned, visible, online activation, the host loads the map shell, runtime modules, and a single map-specific internal stylesheet; it does not add that stylesheet to the stable shared CSS. No map is mounted while its page is inactive.

Hosted discovery is local and progressive, with no preview wait: cached or first usable live data can appear while enrichment continues. The hosted path uses real Nodel responses only; it has no synthetic fixture import, fallback graph, or public fixture selector. Leaving the page pauses work and freezes interaction while retaining the in-document session, camera, selection, inspector, accepted graph, and queued updates. Returning resumes due or remaining work without a full rescan solely because navigation changed. This is browser UI lifecycle behavior, not a rollout or deployment claim.

Hosted topology storage is browser-local and scoped to the host page pathname, independently of hash or Network filter. It is not shared automatically with the standalone experiment, and the host does not read, alias, or migrate standalone storage. Operators can transfer layouts deliberately through **More → Import / export layout**: v2 supports area-free layouts, while v3-aware clients support layouts with areas. Imports merge through the existing confirmation and backup safeguards; imported identities or remembered addresses do not trigger discovery. There is no implicit migration.

### Quality And Coverage Policy

Typed lint, TypeScript, and JsViews checks are required. V8 reports broad production TypeScript coverage, including components and DOM adapters, without a global floor; per-file gates apply only to selected boundary/domain modules at 90% lines, statements, and functions and 85% branches. Property tests cover bounded and grammar-heavy policies. Dependency advisories, deterministic SBOM and license evidence, and pinned CI actions are release gates. Repository policy permits only GitHub-owned actions at full commit SHAs; `security/ci-actions.json` is the canonical maintainer approval record, and action updates remain unmergeable until official tags are independently resolved and the workflows plus manifest change together. Bundle and contract review reports do not auto-ratchet budgets.

### Testing

Real-build tests must own their complete generated project state, including the project/config/script roots, installed dependencies, generated icon assets, output trees, and bundle reports; isolating only Vite's `outDir` is insufficient. Build tests use independent disposable copies and must not write to checkout `dist/`, `build/`, reports, or generated assets. CI tests run against any prebuilt release artifacts as read-only inputs.

The main Playwright suite runs with four local workers and one CI worker intentionally. Four-worker qualification exceeded the existing test timeouts on the smaller CI runner, so CI remains at one worker without weakening any checks. The native `--workers=1` or `--workers=4` command-line override remains available.

The `Build and Test` and tag-triggered release workflows use the same exhaustive, disjoint three-group browser matrix: Chromium desktop light/dark, Chromium mobile light/dark plus forced colours, and Firefox/WebKit desktop. Each workflow's three groups use one worker against the same uploaded, inventory-verified `dist/` produced by that run's `quality` job; browser jobs do not rebuild it. The matrix does not fail fast, and each group gets two retries and a 35-minute Playwright global timeout, with a 45-minute browser step and 95-minute job cap. Actions logs are available for every run; group reports, traces, and hidden Playwright evidence are uploaded only on failure, so recovered retries do not produce failure artifacts. For a browser failure, use the corresponding failing group's trace/report artifact. One deployment smoke check runs only after quality, both Java handoffs, and the selected browser-tests matrix succeeds (all three groups in full mode, or the reused entry), with a 20-minute step and 65-minute job cap; it verifies continuity of that run's exact dist before production approval. For smoke failure, use its failure evidence artifact. The release job depends on all these checks and independently verifies its publication inputs; no manual publication bypass is provided. The workflow contract test checks matrix parity, evidence, timeout, and prerequisite gates.

Browser reuse is an opt-in optimization, not an enabled-by-default policy. PRs always run the full matrix; see [Browser evidence reuse](release-handoff.md#browser-evidence-reuse-decision-troubleshooting-and-rollback) for eligibility, decisions, safeguards, troubleshooting, rollout, and rollback. Smoke, inventory and publication gates remain required.

For focused unit feedback, use `npm run test:watch -- <spec-or-path>`. For focused browser feedback against an existing build, use `npm run test:browser:dist -- <spec-or-path> --workers=1`. These are development aids, not substitutes for the full unit, coverage, browser, deployment-smoke, release, and artifact-continuity gates. Rebuild before browser tests when application source or generated assets change, then run the full suite against the exact tested `dist/` and retain failure diagnostics.

### Decomposition Boundaries

The Stage 6 behavior-preserving boundaries are explicit: editor session, file, restart, and upload logic versus the editor component; bindings controller, model, and lookup logic versus its JsViews adapter; app navigation, restart, and connectivity versus the composition root, theme, and hosts; and actsig model/controller versus timers, DOM, clipboard, and events. Component-contract modules form the fifth hotspot boundary, separating contract data from catalogue, editor, reports, and serialization consumers.

The bindings controller owns presence-aware saved baselines, editable drafts, stable filtered result membership, and replacement selection. Filter application prunes selection, while editing and runtime updates leave the current working set mounted until the filters are explicitly reapplied. Save persists the complete replacement payload with all pending edits and unknown metadata preserved, then advances only the successfully submitted baseline. Local Revert restores that baseline rather than fetching or writing server configuration. Saved binding status is distinct from draft values; direct node navigation resolves the displayed draft name through the shared safe navigation policy and never persists discovered addresses.

Bindings uses the existing app-owned restart refresh path. Dirty drafts return `dirty-preserved` without destructive reload, preserving local editing context and reporting that bindings were not reloaded; clean instances refresh normally. Shared restart reporting is component-neutral and retains existing failure/conflict precedence. This aligns edit preservation with the editor without copying its file-specific reconciliation or pre-save conflict checks. Preserving a draft does not establish server agreement or make unconditional binding writes transactional.

## Input Boundaries

Treat all REST, WebSocket, discovery, build metadata, authored attributes, and signal values as untrusted at the browser boundary.

- `src/api/codecs/nodel-codecs.ts` validates Java Nodel response envelopes before endpoint functions return data to components. Decoders preserve tolerated unknown fields but reject malformed known fields, non-finite sequence/measurement values, unsafe node/file paths, unsafe node URLs, excessive collection sizes, and excessively deep schemas. Decoder errors include only endpoint and structural path context; they do not reflect arbitrary response values.
- `src/utils/urls.ts` owns separate policies for browser navigation, Markdown links, absolute remote-node API bases, image sources, and host reachability probes. `src/utils/node-file-path.ts` owns the shared relative file-path policy. HTML escaping does not make a URL safe. Components must use the relevant policy before assigning `href`, `src`, a browser location, a remote API base, or a node file path.
- Remote node API bases must be absolute HTTP(S) URLs without credentials, query strings, or fragments. Endpoint paths are appended through `remoteNodeEndpoint` rather than string concatenation.
- Markdown may retain only constrained `language-*` classes on `code` elements. Arbitrary classes are removed so signal/backend Markdown cannot reuse application overlay or positioning styles.
- `src/api/request.ts` combines caller cancellation with a default 30-second request deadline. File reads/writes use a documented 120-second deadline, and long-poll requests extend the default deadline beyond their server timeout. A caller abort remains an abort; an elapsed deadline is reported as a bounded `TimeoutError`.

Endpoint functions, not components, are responsible for decoding backend responses. Components still validate navigation/image values at the final DOM sink as defense in depth and must retain visible text or an accessible unavailable/error state when a value is rejected.

## Rules

- Use TypeScript.
- Use custom elements for UI composition.
- Use Tailwind CSS for the base styling system.
- Use Tailwind utilities and named Nodel Tailwind tokens for local component styling.
- Use shared semantic styling classes from `src/styles.css` for repeated controls, surfaces, state variants, and public page-authoring primitives.
- Keep JsViews for schema-form generation and live data binding.
- Do not add placeholder code.
- Do not copy v1 implementation patterns unless a behavior is being intentionally re-created.
- Keep page markup minimal by relying on safe web-component defaults; see `web-components.md`.

## Current Base Layer

The first UI layer is intentionally small:

- `nodel-app` manages theme state.
- `nodel-toolbar` renders the top bar.
- `nodel-page` renders page sections.
- `nodel-row` and `nodel-column` provide simple layout primitives.
- `nodel-control-grid`, `nodel-control-space`, `nodel-group`, `nodel-template`, and `nodel-button` provide touch-focused control layout, labelled passive grouping, repeated authoring fragments, and button primitives for custom node pages.
- `nodel-fader` and `nodel-meter` provide touch-first level control and read-only level display. They share a linear min/max scaling utility, support percent and dB readouts, and the fader reuses the child-aware control pattern to preserve compound rail children.
- `nodel-select`, `nodel-stepper`, `nodel-pad`, `nodel-readout`, and `nodel-palette` extend touch controls with scalable pickers, precise numeric adjustment, directional/momentary control, general value/status tiles, and swatch-first colour selection.
- `nodel-image`, `nodel-icon`, `nodel-qrcode`, `nodel-status-indicator`, and `nodel-status` provide child-aware media, scan-safe QR output, inline status primitives, and stateful status blocks for touch controls.
- `nodel-collapse` renders reusable collapsible panels.
- `nodel-description` renders the current node description from `REST/` as markdown with a collapsed preview.
- `nodel-theme-toggle` switches between light and dark themes and is shown inside the node menu on node pages.
- `nodel-text` provides default body text styling.
- `nodel-node-list` renders the local and network directories as flat, JsViews-backed page-canvas lists with safe full-row links and scope-specific host metadata.
- `nodel-add-node` encapsulates the add-node UI and recipe/node lookup flow.
- `nodel-diagnostics` renders the host diagnostics table.
- `nodel-toolkit` renders the host scripting toolkit reference on the standalone Toolkit page.
- `nodel-console` renders the node console history and command prompt.
- `nodel-log` renders the node activity stream with hold, filter, and row-limit controls.
- `nodel-actsig` renders current-node actions and signals from their JSON schemas with lazy JsViews form materialization.
- `nodel-params` renders current-node parameters from their JSON schema and saves values back to the node.
- `nodel-bindings` renders current-node remote action/event bindings with bulk node assignment, target lookup, and match suggestions.
- `nodel-editor` renders the node file browser/editor with CodeMirror 6 and JsViews-linked controls.

Layout height is established by the active leaf `nodel-page`, which may opt into a dynamic viewport minimum with `min-height="viewport"`; omission and `min-height="auto"` retain normal document flow. `nodel-row` and `nodel-column` are structural carriers that propagate an allocation through the page hierarchy. They are not fill APIs. Only `nodel-group` and `nodel-control-grid` consume `fill`: a direct page-level filled child can share a viewport page remainder, while the existing column rule requires that child to be the sole visible substantive direct child.

Viewport allocation and physical display geometry are separate responsibilities. `nodel-page bleed` is an opt-in leaf-only containment override; it removes page-owned padding and maximum width but does not create viewport height or transfer fill ownership. A display composition therefore uses `min-height="viewport"` on the page and a direct `nodel-control-grid fill` for parent-controlled allocation. `nodel-readout` owns only the opt-in edge-ring SVG geometry and centred formatted value: its circular visual is uniformly inscribed in the host allocation, uses the configured straight-chord ratio, and never makes the page bleed. The app owns the nominal viewport and standard overlay centring, so a modal may overlap the physical mask by design.

The app shell leaves normal-flow toolbar and footer content in flow, so those elements consume intrinsic space before an active viewport page receives the remainder. The core node page (`nodel.html`) opts its toolbar into sticky positioning on narrow or short-landscape viewports. Its top safe-area inset is reserved once as normal-flow app padding; the same inset positions the sticky toolbar and combines with the measured border-box height for document scroll padding. Border-box changes update the measurement, which is removed when the media query stops matching or the toolbar disconnects. The node-menu drawer preserves the underlying page's visual and scroll position while modal focus is contained and restored without scrolling. Authored toolbars and the node-list page (`nodes.html`) remain static. A fixed footer is out of flow but its measured height, including safe-area handling, is reserved by `nodel-app` exactly once. Fixed overlay hosts remain outside layout. Viewport height is a minimum; intrinsic content can grow and scroll rather than being clipped.

Node list and add-node behavior preserve the local vs network split and safe navigation behavior. The flat directories put the count below the controls. Local rows show just the node name, with the host in the count line; network rows use the original host identicon as decoration beside stacked node-name and host text. Neither directory uses a trailing navigation chevron. Row feedback is an inset target with 8px inline breathing room and the shared 5px `rounded-control` radius; inter-row dividers remain straight. On fine hover-capable pointers, navigable names are un-underlined at rest and underline across the whole row hover or keyboard `:focus-visible`; touch and no-hover devices keep the resting underline. Network host text never underlines, and row focus outlines remain visible. Failed reachability keeps safe URLs clickable, dims the decorative host identicon without reducing anchor opacity or readable text contrast, and adds a broken-link icon; unknown and reachable rows retain their normal appearance.

Discovery data remains immutable; the component reconciles it to owned JsViews models by local REST key or canonical network address. Multiple occurrences at one endpoint keep separate models; unchanged occurrences match first, with prior-order matching for the remaining occurrences. The visible window uses observable inserts, removes, moves and field changes. Retained focused rows stay mounted even during reorder. A removed, filtered-out or paged-out row loses its DOM anchor; focus is not transferred to a different node. Same-scope background loading keeps the current list mounted. A network recheck retains the last result for the same node and probe host; new nodes and changed hosts start unknown, and superseded probe generations cannot update the current rows.

Node Activity behavior intentionally preserves the important v1 console/activity mechanics while keeping the implementation inside v2 web components. Description data uses the v1-style relative `REST/` `desc` field, rendered through a sanitized markdown component. Console data uses visible-only relative `REST/console` polling. Activity uses one visible-only WebSocket for the active node with polling fallback through relative `REST/activity`. Actions/signals are loaded from relative `REST/actions` and `REST/events`, paired/grouped like v1, and rendered from JSON schema using JsViews with lazy section expansion rather than the old large-form `Enable` gate. Actions & Signals does not poll definitions: previously unseen local action or event activity triggers one complete snapshot read of both endpoints, which is compared and applied atomically. Restart uses that same non-initial compare/apply path. Existing controls remain visible while a refresh is pending or fails; equal snapshots leave the current UI untouched. Silent additions, removals, or same-name schema changes wait for later unknown activity, activity history/reconnect, or restart. Parameters are loaded from relative `REST/params/schema` and `REST/params`, rendered through the same schema form helpers, and saved to relative `REST/params/save` as a raw parameter object. Remote bindings are loaded from relative `REST/remote/schema` and `REST/remote`, edited as grouped action/event rows, and saved to relative `REST/remote/save` in the v1 backend wire shape. Components that can summarize themselves inside `nodel-collapse` use bubbled `nodel-collapse-preview` events with plain-text preview details rather than coupling directly to the collapse component.

Activity and polling sources are bounded. The activity source has explicit `idle`, `connecting`, `websocket`, `polling`, and `backoff` states; each WebSocket session treats its first `activityHistory` as the authoritative reconnect snapshot, then overlays causally newer live messages that raced ahead of it before publishing, and a WebSocket that does not open within 2.5 seconds is closed and replaced by REST polling. Poll failures back off to a maximum of 15 seconds plus small jitter, and visibility/online recovery triggers an immediate refresh attempt. Poll fetchers must return a fresh snapshot for every completed fetch rather than reuse a previously published object. Activity retains at most 500 logical latest entries and at most 500 queued live updates before flushing. Console and host-log initial and incremental requests are capped at 200 entries, so large gaps page forward by cursor instead of issuing unbounded `9999` requests. Node lists retain at most 1000 rows per refresh, including the `All` display option. Network node discovery refreshes more slowly than local discovery by default, validates discovered addresses before probing, probes only the visible result window first, treats not-yet-probed rows as unknown rather than unreachable, and expands remaining reachability checks in the background. Each connected node-list instance owns one persistent four-slot reachability scheduler across visible work, background work, refresh generations, and reconnects. Cancelled probes retain their slots until they actually settle, so an abort-insensitive request cannot make a later generation exceed the four-request bound. Shared polling data is recursively frozen once at publication for arrays and plain records, and public state snapshots are frozen; subscribers must replace data rather than mutate a published source snapshot.

Signal-bound custom controls use `src/data/signal-bindings.ts` as the boundary between the activity stream and component state. Local event aliases match by Java `SimpleName` identity when their Java matching keys are nonempty; an empty key falls back to exact string equality. This affects alias identity only, not property paths, payload extraction, remote events, or action names. Existing text targets receive the same formatted string values as before, while collection-aware targets can read the extracted raw value as a second handler argument and observe activity loading/error state. Dynamic option controls share `src/data/dynamic-options.ts` for raw payload validation, v1 key/value normalization, fallback child ownership, 200-item limits, keyed DOM reconciliation, and focus-removal metadata. Host components such as `nodel-select` and `nodel-segmented` remain responsible for shell markup, keyboard behavior, state labels, action dispatch, confirmation, and ARIA semantics.

Schema-driven forms implement the source-backed Java Nodel schema dialect documented in `docs/schema-dialect.md`, rather than generic JSON Schema. Normalization/model construction, presence-aware hydration/serialization, and validation are DOM-free layers under `src/schema/`; JsViews and DOM event adaptation remain in `schema-form.ts`. Parameter and binding serializers start from complete loaded replacement payloads and patch only edited declared fields.

`nodel-qrcode` uses the synchronous `qrcode` matrix API with fixed high error correction. It constructs a black-on-white SVG from the returned module matrix using DOM APIs, including the quiet zone, rather than injecting encoder-generated markup or depending on canvas. Invalid non-empty values clear the symbol and expose only a payload-safe error state.

Node editor behavior intentionally preserves the v1 file endpoints while using CodeMirror 6 rather than CodeMirror 5. The editor shell, file browser, controls, and status state are JsViews-linked. CodeMirror owns only the editor viewport. Structured component attributes, values, defaults, consumption modes, actions, signals, events, composition, and authoring styles are maintained in focused modules under `src/component-contract/`; `src/nodel-component-metadata.ts` is a compatibility projection and must not become a second source. `src/editor/nodel-document-definition.ts`, the catalogue, API-diff checks, and the public JSON serializer all consume that aggregate contract. HTML/XML support wraps CodeMirror's native schema completion and bounded lint extension in separately loaded language chunks; diagnostics remain advisory and report through a status channel separate from file operations. Update the canonical contract whenever a supported `nodel-*` API changes.

The browser editor limits text reads and text uploads to 1 MiB and binary uploads to 8 MiB. These limits provide substantial headroom over representative Nodel 2.2.1 recipes sampled during Stage 4, where text files were below 256 KiB and the largest sampled binary was about 242 KiB, while bounding browser and Java-host heap use. Unknown-length text responses require a streaming body; a non-streaming response must provide a bounded `Content-Length`. Java Nodel's file list exposes `modified` timestamps but no reliable size, ETag, `If-Match`, or conditional-save parameter. The editor therefore performs a best-effort pre-write metadata comparison and, for text, a bounded content comparison. Binary writes also compare size when supplied, but a metadata-free binary replacement cannot be detected reliably. These checks detect common concurrent edits but cannot make cross-browser writes atomic because another client can write between the check and the unconditional save request.

Decoded file and recipe list entries carry a derived `portable` or `legacy` compatibility marker. Legacy entries preserve the exact Java/Unix spelling, including colon, backslash, controls other than NUL, non-NFC text, and long names, but never accept traversal, absolute, drive, UNC, NUL, or empty Unix segments. The root recipe base is the exact empty path. Legacy file paths are listed with escaped labels and can only be bounded-read through the exact decoded list capability; they are read-only in the editor and are never saved, deleted, overwritten, or copied during duplication. A selected recipe base is authorized against the exact immutable response from the forced refresh immediately before node creation. Java file and recipe endpoints do not canonicalize symlinks against their roots, so browser lexical checks assume trusted server-managed recipe and node directories and cannot prove symlink containment; these client checks must not be weakened. New editor and typed recipe paths use the stricter NFC-normalized, cross-platform policy and case-folded collision check. When a case-only portable alias is explicitly overwritten, the request uses the existing listed path spelling so `script.py` retains its dedicated save and backup behavior.

### Script Save Reload Coordination

An exact `script.py` save through `REST/script/save` is coordinated with the shared browser restart source. The coordinator reserves a generation synchronously before awaiting `REST/hasRestarted`, so concurrent editors cannot acquire competing baselines. The UI reads a baseline immediately before the save, including a valid `timestamp: null` baseline for a node that has not started yet. A corrective reservation records the exact old unconfirmed expectation ID/generation and is abandoned if that expectation confirms, refreshes, or is superseded before the new save. The baseline is committed to a generation-scoped expected reload only after the save succeeds; activation is deferred until the editor installs the immutable saved revision as its clean baseline. Timestamp changes observed while the save is in flight are retained and confirm the activated expectation immediately, so a fast reload cannot be lost or compared against a stale baseline.

While an expected reload is pending, CodeMirror remains editable and navigation, refresh, and non-script file operations retain their existing guards, but another exact `script.py` save is disabled for every editor instance and for both the Save button and keyboard shortcut. A committed expectation is page-global and is not canceled when its initiating editor disconnects; only prepared/uncommitted work is owner-cancelable. Normal saves, create/upload saves, and case-safe overwrite paths all use the same coordinator-global write gate. A corrective preparation does not replace an unconfirmed expectation until its script save succeeds, so a failed or canceled correction leaves late recovery available. The editor exposes reload progress in a separate live status so ordinary typing status cannot erase it. After 30 seconds without a changed start timestamp, the expectation becomes unconfirmed rather than failed. Local edits remain visible, Console should be checked, and a corrective `script.py` save is available only after explicit confirmation, including when the selected clean buffer is unchanged; that save supersedes the old expectation and starts a new generation. A late timestamp change can recover an unconfirmed expectation unless a corrective save has superseded it.

Confirmation means only that `REST/hasRestarted` returned a newer start timestamp. It does not mean that the node is ready because a REST request succeeded or because a console message contains a particular string. The app awaits explicit console/activity source outcomes on the requested refresh generation; failures, unresolved waits, aborts, and superseded work cannot produce verified-success messaging. Expected polling uses immediate retries for successful long-poll responses, but increasing capped backoff for request failures and a slower unconfirmed cadence. The app passes the expectation generation to restart-aware children. Every restart-aware child returns an explicit verified, dirty-preserved, conflict, failed, aborted, or superseded outcome; missing or non-reporting outcomes are treated conservatively as verification failures. A clean, unchanged selected `script.py` buffer may be replaced by the bounded remote content and receives a new clean metadata baseline. Dirty or newly changed buffers are never replaced: if the remote content still equals the saved baseline, metadata is updated while local edits remain unsaved; otherwise the editor preserves local text and reports an explicit conflict or unknown baseline requiring the existing safe resolution path. Missing-file recovery remains local-buffer based. Refresh results are generation-checked so stale work cannot mutate a newer expectation, and explicit false, conflict, failure, aborted, or superseded results cannot produce a “View is up to date” message.

This coordination prevents repeat `script.py` saves from racing the reload within this Web UI and preserves local browser edits, but it does not make Java Nodel's unlocked, unconditional script write atomic, prevent another client from writing concurrently, or make the first save itself transactional. A timeout is not proof that startup failed. `hasRestarted` advances only after Java reaches its successful start-timestamp update, so a broken script or a startup that runs longer than 30 seconds can remain unconfirmed even when the initial save request succeeded.

Node duplication deliberately does not delete an incomplete destination automatically. Java Nodel exposes destructive removal relative to the current destination node, but creation returns no ownership token and removal has no conditional identity or revision check. A destination can fail readiness before the browser can verify its state, and another operator can modify or replace it after creation. Automatic cleanup could therefore delete valid work after a race. Cancellation and partial-copy failures retain the destination URL and report that the node may be incomplete; an operator must inspect it and use the normal explicitly confirmed node-removal workflow when cleanup is appropriate.

`nodel-app` also owns page navigation. It discovers declared `nodel-page` elements, creates the toolbar navigation model, tracks the active page, and hides inactive pages with the `hidden` attribute. Nested `nodel-page` elements create toolbar submenu groups. This preserves the v1 behavior concept without using Bootstrap dropdowns or jQuery page switching.

When an app connects or reconnects, `nodel-app` applies a synchronous suspended page state first and only then runs the queued navigation transition. Route-aware components that use the shared visibility scope therefore begin in the suspended state and can render without creating active resources until the active route is known.

## Styling Layer

The five core administration hosts `nodel-console`, `nodel-actsig`, `nodel-log`, `nodel-params`, and `nodel-bindings`, plus `nodel-editor`, use a 36px compact default and support explicit `nodel-controls-compact` (36px) and `nodel-controls-touch` (56px) host classes. On `nodel-editor`, sizing applies only to editor-owned toolbar, add-file form, and import-retry controls. Its CodeMirror editing surface and internal panels are not density targets; editor font, line height, and panel geometry remain unchanged. Touch sizing wins if both classes are present. This is not automatic device detection or a general wrapper override. Public controls outside eligible hosts keep their own sizing API. Multiline editors, checkbox glyphs, and native range/picker affordances are deliberate exceptions. See `docs/web-components.md` for authoring details.

Tailwind is the primary styling layer. Use utilities directly for local layout, spacing, sizing, typography, responsive behavior, and simple color styling. Use the Nodel token utilities from `tailwind.config.ts`, such as `text-nodel-muted`, `text-nodel-fg`, `bg-nodel-surface`, `border-nodel-border`, `ring-nodel-accent`, `rounded-control`, `rounded-card`, and `rounded-panel`, instead of repeated arbitrary CSS-variable utilities.

Common UI primitives still live in `src/styles.css` as semantic classes backed by Tailwind tokens. Use `.nodel-button`, `.nodel-field`, `.nodel-card`, `.nodel-panel`, `.nodel-popover`, `.nodel-list`, `.nodel-list-item`, `.nodel-menu-item`, `.nodel-alert`, `.nodel-link`, and `.nodel-choice` for repeated controls, surfaces, and user-authored page primitives. Treat `.nodel-card` as a passive flat bordered display surface. Standalone `.nodel-list-item` elements are bordered tappable rows; dense related navigation should use one `.nodel-list` collection boundary with divided rows, rather than a separate border around every row.

Light and dark themes use shared neutral solid surface tokens: near-white light page backgrounds and charcoal dark page backgrounds, white enabled light fields, and theme-matched cards, panels, popovers, and controls. Closed disclosure headers use the subtle surface; expanded headers match their owning content surface. Hairline borders separate adjacent surfaces, while routine cards, panels, and controls remain flat. Shadows are reserved for floating UI and genuine editor-status overlays. Interactive controls have separate control tokens for resting, active, and pressed states so touch users can identify tappable elements without hover. Triplet tokens are written as RGB channels, for example `--nodel-bg: 250 250 250` and `--nodel-status-track-background: 229 229 229`, then consumed with `rgb(var(--nodel-bg))`; complete colour tokens such as `--nodel-control-background: #303030` are used directly. Prefer those semantic primitives over hard-coded gradients, alpha surfaces, or decorative shadows so user-authored pages inherit future theme updates.

Solid button press-state tuning uses the tokenized filters `--nodel-solid-button-hover-filter` and `--nodel-solid-button-active-filter`: light mode uses `brightness(0.95)` and `brightness(0.9)`, while dark mode uses `brightness(1.05)` and `brightness(1.1)` respectively. These complete filters preserve readable on-fill text contrast while giving a visible pressed-state lift.

Control authoring is composition-first. `nodel-group` owns visible labels, passive card/panel backgrounds, and padding. `nodel-status` owns stateful status block semantics and should be used when the surrounding surface itself represents runtime health/state. Individual controls own behavior, state, accessible names, and the tactile styling of actual interactive parts. Component `label` attributes are accessibility-only fallback labels; use `nodel-group label="..."` when text should be visible. Keep `variant` and `tone` scoped to the interactive/status part of a control, not to component-owned wrapper cards. `nodel-control-grid` remains the only equal-cell grid primitive, so groups and status blocks should be placed inside grids or contain grids rather than growing their own column API. `fill` is a child request supported on `nodel-group` and `nodel-control-grid`, not a page, row, column, or viewport sizing attribute. A column consumes it only for a sole visible substantive direct child; an active viewport leaf page also consumes it for direct children that share the page remainder. Filled control grids retain equal fractional rows subject to control minimums; filled groups preserve their existing inner composition.

Use variant and state classes such as `.nodel-button-primary`, `.nodel-button-danger`, `.nodel-button-ghost`, `.nodel-menu-item-active`, `.nodel-alert-danger`, `.is-disabled`, and `.is-unreachable` when behavior or public API drives appearance. Keep raw CSS for theme variable definitions, custom-element defaults, generated markdown content, CodeMirror/editor styling, CSS-variable-driven layout, third-party widgets, and complex runtime selectors.

The sans stack is native-system only so deployed pages do not depend on an unavailable webfont. Shared styling provides `prefers-reduced-motion`, `prefers-contrast`, and forced-colours fallbacks; do not replace semantic controls with arbitrary translucent surfaces that bypass those modes. CSS overrides should use the documented semantic classes and custom-property contracts, preserve channel-triplet token formats where specified, and leave component-owned open surfaces transparent so the actual panel or schema-card owner remains visible.

## Stable Head Contract

User-authored pages should reference the stable v2 entry files, not the Vite source entry:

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
<script type="module" src="./v2/nodel-webui.js"></script>
```

Place this synchronous bootstrap before the stylesheet to set the initial theme from a valid root theme, then the stored preference, then the system preference. It tolerates unavailable storage and media queries. The connected `nodel-app` remains authoritative: explicit `theme="light"` or `theme="dark"` wins, otherwise it keeps the root synchronized with stored and system preferences. The stylesheet also recognizes an explicit `nodel-app theme="light|dark"` before upgrade, so fixed-theme pages do not need a matching root `data-theme` value.

The page title can then be controlled by `nodel-app title="..."`.

Vite source pages may reference `/src/main.ts` during local dev. Built/deployed pages should reference the stable v2 support files.

This contract also applies to pages authored after a release. They do not need to be listed in `vite.config.ts` and must not import source modules. The stable script eagerly registers the Custom UI Components listed in `web-components.md`, scans initial markup for Core Nodel Components, and observes later insertions so ordinary static markup remains sufficient. Core implementations are loaded from a fixed internal dynamic-import registry; authored tag names never become import paths. The loader deduplicates concurrent requests and dispatches a bounded `nodel-component-load-error` event on `window` when a known core module cannot load.

Advanced module pages may explicitly await a core definition before creating it:

```js
import { loadNodelComponent } from './v2/nodel-webui.js';

await loadNodelComponent('nodel-editor');
const editor = document.createElement('nodel-editor');
document.body.append(editor);
```

`loadNodelComponent()` accepts only documented lazy core tags. Public primitives and the app-owned toast, confirmation, and connectivity hosts are already registered when the stable module finishes evaluating. The complete stylesheet remains in `nodel-webui.css`; JavaScript component loading does not require page-specific CSS builds or Tailwind scanning. JsViews starts only when a connected JsViews-backed component requests it, while CodeMirror and Chart.js remain behind their component-specific dynamic imports.

The public `components.html` catalogue is the one intentional exception to the normal node-backed control path. Its module script carries the internal `data-nodel-runtime="memory"` marker, which the first import in `src/main.ts` detects before custom elements are registered. That import installs a page-local, closed-loop in-memory action/signal runtime for catalogue demonstrations. The runtime seeds the signal examples and resolves catalogue actions without calling `REST/actions/*/call` or opening the node activity stream; mapped actions publish synthetic local signal entries so related examples stay synchronized. Other pages omit the marker and retain the default REST/WebSocket adapters. The marker is an implementation detail of the catalogue page, not a public custom-page attribute.

## Test Deployment

The deploy script follows the v1 convention of a root page plus versioned support files. It is a live test override for a development Nodel host, not the production installation mechanism for this project.

`npm run deploy:preview` writes the same structure inside the project at `build/deploy-preview/`. Use this for local smoke tests that should not touch a running Nodel content directory.

The isolated test interface builds first and invokes `scripts/deploy.mjs` with an
explicit sibling Java checkout and disposable target. It clears and replaces
that target only after managed-target, inventory, and handoff checks. Production
Nodel builds consume a validated release bundle through their separate Java
build/integration process; this repository has no production installer.

Both deployment commands write:

- `index.htm` into the target content root as the non-visual redirector.
- visual pages such as `nodes.html`, `nodel.html`, `toolkit.html`, and the user-facing `components.html` catalogue into the target content root.
- built JavaScript, CSS, and `nodel-components.json` under the `v2/` support folder in that same target.
- the complete generated icon artifact set, including `nodel-icons.json`, its searchable catalogue, and every declared `v2/icons/` shard.

This lets the custom content root override the built-in default document and visual pages for testing without replacing the built-in v1 support files. The deployment contract fixes the support subdirectory at `v2/`; there is no `--support-subdir` deployment option. Changing it requires a new manifest and release contract rather than a per-command override.

## Release Bundle

Version tags matching `package.json` publish a versioned release ZIP through GitHub Releases. Its handoff layout contains the five built entry pages, the complete `v2/` support directory, `LICENSE`, `THIRD-PARTY-NOTICES.md`, `RELEASE_NOTES.md`, `SBOM.cdx.json`, `THIRD-PARTY-LICENSES.json`, `deployment-manifest.json`, `PRODUCTION_HANDOFF.md`, and `release.json`; tagged handoffs also carry normalized `java-handoff/dev.json` and `java-handoff/master.json` reports. `deployment-manifest.json` maps integration policy, while `release.json` identifies the exact release and hashed artifact inventory, including the exact `v2/nodel-components.json` path, schema, and SHA-256.

Archive construction fixes entry ordering and source timestamps, while archive
verification enforces the exact root, path safety, duplicate rejection, and
hash inventory. This is deterministic release layout evidence, not a claim of
bit-for-bit reproducible ZIP bytes across ZIP implementations or environments.

The release contract includes `index.htm`, `nodes.html`, `nodel.html`, `toolkit.html`, the user-facing `components.html` catalogue, and `RELEASE_NOTES.md`. Consumers must install the entire `v2/` directory because the stable JavaScript and CSS entry files can reference hashed chunks and assets, and `nodel-icons.json` references hashed catalogue/shard assets. Other projects should consume a pinned release and checksum rather than rebuilding this project or downloading a mutable branch artifact.

The runtime targets the tested Java Nodel API directly and does not perform generic feature negotiation. The release manifest schema is version 6 and records the supported API contract range, release-process CI/environment provenance, the canonical `dist` inventory digest, the hash-bound component-contract descriptor, deterministic production dependency evidence, and normalized hash-pinned Java handoff reports. This is a project-owned version for the source-backed REST/WebSocket contract recorded in `test/fixtures/java-nodel-api.json`, not the Java host's `nodelVersion` and not a value negotiated at runtime. A consuming Java build maps its implementation to this contract during packaging. Alternative-backend negotiation can be designed later from a concrete cross-backend requirement.

This repository produces the web UI release bundle; it does not install production host files or mutate a Nodel service. The future consuming Nodel build must verify the ZIP, checksum, provenance, and `release.json`, compare `deployment-manifest.json`, preserve V1 by default, and require approval for the `index.htm` collision. It is responsible for packaging the complete support directory, MIME types, compression, cache policy, upgrade/rollback behavior, and deployment security headers. See `release-handoff.md`.

The Stage 0 build and request baseline is recorded in `production-baseline.md`. It is informational rather than a permanent size budget and should be refreshed after intentional runtime-loading changes.

### Release Validation

- `npm run build` runs type checking, JsViews compliance, all Vitest tests, the production build, and the built-entry release gate. The gate verifies every entry page, stable assets, the exact component-contract schema/package envelope, the catalogue's single in-memory runtime marker, authored-page modal defaults, and explicit core-page overlays.
- `npm run verify:dist -- --write` creates the canonical, path-safe `build/dist-inventory.json` checkpoint from the exact `dist/` tree and deployment manifest. `--check` regenerates it and requires canonical JSON, unchanged file entries, manifest hash, and inventory digest; the report contains no machine-specific source path.
- `npm run test:browser` retains its developer convenience build. `npm run test:browser:dist` runs the exhaustive Chromium theme/device/forced-colours matrix plus focused Firefox and WebKit functional and visual release projects against the existing exact `dist/`; it does not install dependencies or rebuild `dist/`. Both local and CI invocations use the Linux AMD64 Playwright image pinned by tag and digest in `browser-test-environment.json`, bind the already-selected Node `24.15.0` executable, and apply `e2e/playwright-fontconfig.conf` so `system-ui` resolves to the locked dev-only DejaVu Sans TTF package without changing production styling or release assets. Binding the host executable deliberately limits the wrapper to Linux x64; macOS, Windows, and ARM development uses the Ubuntu CI job or a Linux x64 VM, and deployment smoke additionally uses Linux host networking. Preflight records the image, Node/npm/Playwright versions, browser versions, Fontconfig, FreeType, and resolved font. CI writes a checkpoint before browser testing, checks it after deployment smoke, passes it to release preparation, and checks it again after packaging.
- `npm run test:deployment:smoke` never builds. It requires managed markers on `build/deploy-preview` and `build/stage11-host/custom/content`, serves both roots with Chromium, checks five pages/status, stable V2 asset loading, the component-contract schema/package envelope, the catalogue memory runtime, and core offline shells. It is a layout smoke boundary, not a Java API, Java package, V1 live-host, or production rollback test.
- Catalogue runtime tests must report no action/activity backend calls or node WebSockets.
- Before a tagged release, duplicate a disposable live node containing text, image, archive, nested, configuration, backup, and generated files. Verify byte preservation, nested paths, generated/backup filtering, opt-in configuration copying, transparent partial results, and `script.py` last. Remove the disposable nodes after validation.
- Exercise modal offline recovery on a representative authored touch page and overlay recovery on `nodes.html`, `nodel.html`, and `toolkit.html` without losing page state or shifting layout.
- Exercise `nodel-link` on same-host discovery, remote-host discovery, missing-node fallback, and unreachable-node fallback.
- Review light, dark, narrow mobile, wide desktop, reduced-motion, and forced-colours baselines before publishing.

## JsViews

JsViews stays in the stack for schema-driven forms.

Use JsViews for components with async state, polling/live data, interactive lists, popovers, autocomplete results, drawers, and schema-driven controls where incremental DOM updates preserve focus and avoid unnecessary redraws. Keep shell-once imperative DOM for stable editor/markdown hosts and tiny static components. Avoid whole-component `innerHTML` replacement for interactive or frequently-updated components unless the DOM is intentionally disposable.

Future form code should use:

- `{^{}}` for live bindings.
- `data-link` for element and attribute bindings.
- Explicit cleanup when linked DOM is removed.

See `jsviews-bindings.md` for examples.

# Konva topology canvas experiment

This browser experiment explores a canvas-based local topology view. It is isolated from the production UI and is not a supported production feature. Readable layout and cache are enabled by default; build with `VITE_KONVA_READABLE=0` to roll back. The build writes to `build/experiments/konva-canvas/`, **not** the public `dist/` directory.

## Working to date

- **Read-only discovery.** Local inventory and **HTTP advertisements only** start together. The canvas follows advertised and referenced nodes progressively, with up to four concurrent discovery/inspection requests and a four-per-second rate limit with a burst of four. A complete configured assignment can be shown even when its target is unreadable; an unset assignment does not draw a wire. A wire shows configuration, not reachability or signal activity.
- **Discovery details.** Click the node count beside Topology to see which binding lists were read, which checks are still pending and which nodes need attention. The count covers this scan, not cards shown only from saved history. **Locate** opens the affected card without retrying discovery or rearranging the map. Inventory problems are reported separately from individual read failures.
- **Host and presence.** The identicon below the location glyph uses the same display host as Network, not physical machine identity. Unknown or ambiguous hosts have no identicon. An amber outline means a reference was not discovered or a previously seen node missed one complete check. Red means two qualifying misses. Incomplete inventory does not count as another miss. Rediscovery clears the outline. Confirmed presence history is device-local and is not included in shared layouts.
- **Refresh.** In Discovery details, refresh the entire topology or pause **Background checks**. In the inspector use **Refresh bindings** for the selected owner or **Recheck binding** for the owner of an exact connection. Background work normally starts at most one request every two seconds per visible window; local and HTTP inventories are due every 60 and 120 seconds. A sweep can take tens of minutes. Pausing does not disable explicit rechecks or successful-save notifications. Prompt updates from another tab require the updated node UI and the same runtime origin and browser. Notifications carry an owner name, never configuration; the canvas re-reads it.
- **Wiring health.** A normal-width red connection marks a fault reported by its caller (actions) or subscriber (events). The inspector shows the reason and observation age. `Wired` does not prove execution or delivery. Binding state is read only for configured kinds from `REST/remoteActions` and `REST/remoteEvents`; unsupported, stale or mismatched data is unknown. Dashed wires are last-known assignments, not confirmed wiring faults. For diagnostics append `&health=off` to disable status reads, or `&refresh=off` to keep startup-only discovery.
- **Connection inspector.** In **Pan**, click a card body to inspect its bindings; linked titles still navigate. In **Select**, a plain card click updates an open inspector, while Shift-click and box selection preserve its subject. Click a wire or socket to inspect its connections; shared ink and overflow controls offer a one-off choice. The inspector filters by text or type, scopes the list, pages results, and opens binding details with source/destination navigation and trace. Its **Node menu** includes card sizing and saved-map removal when available. **P** focuses the inspector; **[ / ]** browse visible ports and **Space** traces the focused port. Close, Escape or a blank click dismisses inspection; dragging or zooming does not.
- **Direct wires (default).** In **View → Wire style**, choose **Straight**, **Curved** (initial choice), or **Soft directional**. All three styles extend straight out from each socket before turning, even when the connection doubles back behind its own card. This browser-local preference is separate from saved layouts. Each binding follows its endpoints during movement, passing behind unrelated cards. Select a card to emphasise neighbours; trace a wire or socket to see it above the cards. This overlay never takes clicks from a card. Use the inspector to reach obscured bindings. Run `node test/konva-direct-wires.browser.mjs` for the focused browser check.
- **Layout and movement.** **Arrange by connections** accounts for card size, keeps manually pinned positions, and asks before changing the layout. **Pan** is the default. In **Select**, drag a rectangle on empty canvas and Shift-click to add or remove cards. Drag any selected card to move the set in **either** tool; an unselected card moves alone. In Select, Space+drag on empty canvas pans without clearing the set. **Esc** cancels an active drag. After drop, **Undo**, **Ctrl+Z**, or **Cmd+Z** (with canvas focus for the shortcuts) restores the last move as one edit, including the original pin states.
- **Adaptive Arrange.** The split control offers **Automatic** (default), **Directional** (prior placement) and **Balanced**. Changing the picker only changes the pending proposal; confirmation follows snapshot → validate → save → publish. The last successfully confirmed policy is a separate browser-local preference. Automatic keeps ranks directional through 12 peers; larger ranks test contiguous port-order cuts using actual card heights and gutters, capped at eight columns. Pins, pending reservations and overlaps remain validation constraints; Arrange yields between candidate batches, cancels on stale changes and never waits for discovery. Initial known nodes use the selected policy; late arrivals do not repack mounted cards.
- **Quiet layout saves.** Undo and oversized group drops leave the current layout and focus in place while saving, without opening a dialog. Saves still pending at 250 ms show a nonmodal status that becomes more prominent after 2 s. An unsuccessful save leaves the previous layout and Undo available; recoverable storage failures offer Retry, Cancel, or Apply without saving. Cross-tab conflicts require reload rather than overwriting the newer layout; export the current view first if needed. Explicit Arrange still previews and asks for confirmation.
- **Readable zoom.** Adaptive detail retains port text longer, then simplifies labels to neutral bars and omits them at smaller scales; titles remain readable longer and become a non-intercepting full-name tooltip when hidden. **View → Node detail → Full** restores the original artwork. These display choices do not change card geometry, ports or layout.
- **Remembered map.** Local mode can restore displayed cards, pins, positions, camera and last-known configured bindings from browser-local storage, keyed by the current page pathname. Last-known bindings remain unconfirmed until current owner evidence verifies them; incomplete discovery does not erase that history. **Remove from saved map** only removes a card after a sufficiently complete scan finds neither the node nor a current reference; it does not delete anything from Nodel. Storage is not shared automatically with the v2 page.
- **Open a node.** The inspector's external-link button opens the current local UI or the single validated UI address from this scan. A search icon instead opens Network search for an ambiguous or unavailable destination. This is separate from Follow, which moves the view within the map. No additional lookup is made when inspecting a card.
- **Multiple advertised addresses.** A logical owner remains one card. For owners with multiple validated routes, the experiment compares readable binding configurations rather than choosing from a host reachability probe alone. One complete binding read can be used when the other route is unreadable; matching complete configurations can use the last working address or deterministic order. Disagreement is shown as **Conflicting configurations** with no winner, and incomplete/deferred work is not treated as agreement. Open **Node menu → Address diagnostics** for the selected address, text-only alternatives, host response versus binding-read outcome, check age and a sanitized reason. **Refresh bindings** starts a fresh comparison; **Refresh topology** recollects inventory. A reachable host does not prove readable topology bindings. Cross-origin topology reads require readable, redirect-safe responses; a generic browser request failure does not establish CORS or any other particular cause. These address observations are session-only, are not physical machine identity, and do not create links or manual route pins. If comparison is unavailable or conflicting, use the existing Network search fallback; retry after the advertised routes or read policy change.
- **Alignment.** Orange guides compare nearby card edges and centres while dragging. **View → Snap to guides** is off by default. The setting stays on this device. A multi-card drag aligns the selection's outer bounds and preserves relative positions.
- **Areas.** In a remembered layout, choose **Draw area** and drag on blank canvas, or **More → Areas → Create area** for keyboard entry. Choose a label and colour, then save. Click a label to edit, drag the label to move, and drag a selected corner to resize. Use the Areas list to locate or edit an obscured area. Areas stay behind wires; their interiors do not capture clicks. They never move cards, assign membership or change Arrange. Area edits share the single-step layout Undo.
- **Portable layout.** Area-free exports remain v2. Maps with areas require a v3-aware client; export a v2 backup before adding areas if you need one. Import previews a merge by stable area ID: confirming updates matching areas and adds new ones. Neither omitted areas nor a v2 import delete local areas. Labels may reveal site information. Layouts carry node identities, positions, pins, sizes and camera, not binding assignments or UI URLs. Older routing hints can round-trip as inactive data; direct wires always follow the current sockets. Unmatched positions wait for discovery without creating cards or requests.

The remembered view is browser-local and keyed by pathname; it is not a server-side topology database. Availability of current inventory and owner details depends on the host's read-only HTTP responses. Incomplete or unavailable discovery is surfaced rather than treated as a complete graph. These fixture results do not guarantee behavior on all graphs, viewports, browsers or hardware. The experiment does not provide general graph editing or remote configuration; no production integration or live-host performance claim is made.

## Run locally

From the repository root, install dependencies if needed, then start the isolated Vite page:

```sh
npm ci
npm run dev:experiment:konva
```

The standalone page defaults safely to synthetic data; `?source=synthetic&nodes=50` selects the 50-node fixture. For local data, serve the standalone page from the **same origin as a compatible Nodel host** and use `?source=local`. A plain Vite server does not provide Nodel's REST endpoints. The standalone entry owns its startup and page-visibility lifecycle; this experiment is not part of normal navigation or deployment.

To make and serve the standalone build instead:

```sh
npm run build:experiment:konva
npm run preview:experiment:konva -- --host 127.0.0.1 --port 4179 --strictPort
```

Open `http://127.0.0.1:4179/topology-canvas.html`. The preview serves only `build/experiments/konva-canvas/`; it does not overwrite or extend public `dist/`.

Use `VITE_KONVA_READABLE=0 npm run build:experiment:konva` to build the rollback. The pure star fixtures check 6/24/100 peers: small ranks remain directional, the 24-peer case selects three balanced contiguous columns with over 50% less vertical span than Directional, and 100 peers stay within the eight-column cap. The loopback browser probe renders 6/24/100 referenced-peer maps and exercises picker → confirmation → save. These are deterministic fixture checks; they make no device-level latency, memory or live-host claim.

## Browser validation

The opt-in Playwright acceptance suite is restricted to an HTTP loopback preview. With the preview running, use a second terminal:

```sh
KONVA_EXPERIMENT_URL=http://127.0.0.1:4179 \
  KONVA_LOCAL_EVIDENCE_DIR=test-results/konva-evidence \
  npm run test:browser:konva-local
```

It exercises local-mode startup, edge navigation, selection/movement, overflow rails, and session layout in Chromium. This suite does not require a live Nodel host for its deterministic fixture cases; checks that depend on actual HTTP advertisements require a compatible same-origin host. The static benchmark and its methodology are documented in [report.md](report.md); run it separately with `KONVA_EXPERIMENT_URL=http://127.0.0.1:4179 node experiments/konva-browser/benchmark.mjs`.

Local startup has a **0 ms default preview wait**. An optional 3000 ms comparison is test instrumentation, not the normal startup behavior: use a Vite `konva-preview-test` mode build with `VITE_KONVA_PREVIEW_MS=3000` and compare against the same mode with `VITE_KONVA_PREVIEW_MS=0`. The startup shell accepts these configured delays only in that test mode (also 1500 ms); they do not change the ordinary development/preview default.

Some geometry checks use the longer preview to compare settled layouts. To run those against a static bundle, stop the preview, run `VITE_KONVA_PREVIEW_MS=3000 npm run build:experiment:konva -- --mode konva-preview-test`, and restart the preview. Use `KONVA_EXPERIMENT_DIST` if the build output was redirected. Keep comparison results separate from production-timing results.

Focused Chromium checks for browser storage, layout backup, and gesture performance:

```sh
npx playwright test --config test/playwright.konva-remembered.config.ts
npx playwright test --config test/playwright.konva-portable-layout.config.ts
npx playwright test --config test/playwright.konva-bounded-gesture.config.ts
```

The gesture probe measures a fresh candidate by default; set `KONVA_PROBE_BASELINE_BUNDLE` to a previously built standalone bundle for a same-device comparison. Fixture tests are not a live-host deployment check.

For quiet-save acceptance, filter the remembered suite with `--grep 'quiet .*Undo|physical 257-card|P6 ordinary Move Undo|P6 rejects an external'`. These Chromium fixtures hold real IndexedDB transactions open and record native modal and focus events; the startup-shell unit tests check the exact feedback thresholds with fake timers.

For §2 release and focus checks, run `npm run test:browser:konva-local -- selection.pw.ts --grep 'connection inspector'` against the 0 ms loopback preview, and filter the remembered suite with `--grep 'connection inspector|cached Power socket|unrelated live enrichment'` for cached evidence and late retargeting.

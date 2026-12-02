# Konva topology canvas experiment

This is an opt-in browser experiment for exploring a canvas-based local topology view. It is isolated from the production UI and is not a supported production feature. The build writes to `build/experiments/konva-canvas/`, **not** the public `dist/` directory.

## Working to date

- **Read-only discovery.** Local inventory and **HTTP advertisements only** start together. The canvas follows advertised and referenced nodes progressively, with up to four concurrent discovery/inspection requests and a four-per-second rate limit with a burst of four. A complete configured assignment can be shown even when its target is unreadable; an unset assignment does not draw a wire. A wire shows configuration, not reachability or signal activity.
- **Connection inspection.** Blue action calls go from a hollow remote alias to a filled local action; teal event deliveries go from a filled local event to a hollow remote alias. Arrows show direction. The router uses smooth curves, rounded detours, or self-loops according to the geometry, not the binding type. Click a wire for one binding or a socket for all bindings on that port. On dense cards, the symmetric overflow chevrons page ports; the counts and overflow sockets open **Connection details** to select an exact binding. With canvas focus, **P** opens the binding list, **[ / ]** browse visible ports, and **Space** traces the focused port.
- **Layout and movement.** **Arrange by connections** accounts for card size, keeps manually pinned positions, and asks before changing the layout. **Pan** is the default. In **Select**, drag a rectangle on empty canvas and Shift-click to add or remove cards. Drag any selected card to move the set in **either** tool; an unselected card moves alone. In Select, Space+drag on empty canvas pans without clearing the set. **Esc** cancels an active drag. After drop, **Undo**, **Ctrl+Z**, or **Cmd+Z** (with canvas focus for the shortcuts) restores the last move as one edit, including the original pin states.
- **Remembered maps.** Real mode restores previously displayed cards, pins, positions, camera and last-known configured wires from IndexedDB. Dashed wires remain unconfirmed until a current owner read verifies them. Incomplete scans retain unverified history. **Remove from saved map** is offered only when a sufficiently complete scan finds neither the node nor a current reference to it; it does not delete anything from Nodel. Use `?source=local&rememberedMap=off` for live-only rollback without clearing the saved map.
- **Layout backups.** Export/import includes node identities, positions, pins and camera, not wires, endpoints or routes. Import previews a merge and holds unmatched positions until discovery finds those nodes; it does not create cards or requests.

The remembered view is browser-local and scoped to the page; it is not a server-side topology database. Availability of current inventory and owner details depends on the host's read-only HTTP responses. Incomplete or unavailable discovery is surfaced rather than treated as a complete graph. The experiment does not provide general graph editing, remote configuration, or guarantees for every Nodel deployment. Further work includes broader host/browser validation, usability and performance review on real inventories, and deciding which (if any) behavior belongs in a production UI.

## Run locally

From the repository root, install dependencies if needed, then start the isolated Vite page:

```sh
npm ci
npm run dev:experiment:konva
```

The dev server opens the synthetic canvas by default. For live data, serve the standalone page from the **same origin as a compatible Nodel host**, then choose **Local configuration** or append `?source=local`. A plain Vite server does not provide Nodel's REST endpoints. The experiment is not part of normal navigation or deployment.

To make and serve the standalone build instead:

```sh
npm run build:experiment:konva
npm run preview:experiment:konva -- --host 127.0.0.1 --port 4179 --strictPort
```

Open `http://127.0.0.1:4179/topology-canvas.html`. The preview serves only `build/experiments/konva-canvas/`; it does not overwrite or extend public `dist/`.

## Browser validation

The opt-in Playwright acceptance suite is restricted to an HTTP loopback preview. With the preview running, use a second terminal:

```sh
KONVA_EXPERIMENT_URL=http://127.0.0.1:4179 \
  KONVA_LOCAL_EVIDENCE_DIR=test-results/konva-evidence \
  npm run test:browser:konva-local
```

It exercises local-mode startup, edge navigation, selection/movement, overflow rails, and session layout in Chromium. This suite does not require a live Nodel host for its deterministic fixture cases; checks that depend on actual HTTP advertisements require a compatible same-origin host/routing context. The static benchmark and its methodology are documented in [report.md](report.md); run it separately with `KONVA_EXPERIMENT_URL=http://127.0.0.1:4179 node experiments/konva-browser/benchmark.mjs`.

Local startup has a **0 ms default preview wait**. An optional 3000 ms comparison is test instrumentation, not the normal startup behavior: use a Vite `konva-preview-test` mode build with `VITE_KONVA_PREVIEW_MS=3000` and compare against the same mode with `VITE_KONVA_PREVIEW_MS=0`. The startup shell accepts these configured delays only in that test mode (also 1500 ms); they do not change the ordinary development/preview default.

Some geometry checks use the longer preview to compare settled layouts. To run those against a static bundle, stop the preview, run `VITE_KONVA_PREVIEW_MS=3000 npm run build:experiment:konva -- --mode konva-preview-test`, and restart the preview. Use `KONVA_EXPERIMENT_DIST` if the build output was redirected. Keep comparison results separate from production-timing results.

Focused Chromium checks for browser storage, layout backup, and gesture performance:

```sh
npx playwright test --config test/playwright.konva-remembered.config.ts
npx playwright test --config test/playwright.konva-portable-layout.config.ts
npx playwright test --config test/playwright.konva-bounded-gesture.config.ts
```

The gesture probe measures a fresh candidate by default; set `KONVA_PROBE_BASELINE_BUNDLE` to a previously built standalone bundle for a same-device comparison. Fixture tests are not a live-host deployment check.

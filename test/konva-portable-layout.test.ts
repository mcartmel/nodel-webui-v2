// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import type { LayoutArea } from '../src/experiments/konva-canvas/layout-area';
import { localNodeKey } from '../src/experiments/konva-canvas/local-graph';
import { createMemoryRememberedAdapter, rememberedRowBytes } from '../src/experiments/konva-canvas/remembered-map-adapter';
import { decodePortableLayout, encodePortableLayout, encodePortableLayoutAsync, PORTABLE_LAYOUT_MAX_BYTES } from '../src/experiments/konva-canvas/portable-layout-codec';
import { sha256Hex, portableRouteFingerprint } from '../src/experiments/konva-canvas/portable-route-fingerprint';
import { createPortableLayoutControls, type PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';
import { assignmentKey, canonicalRouteIdentity, rememberedMapScope, rememberRepresentation, REMEMBERED_MAP_LIMITS, routeAssignmentKey, routeFingerprintInput, type RememberedLayout } from '../src/experiments/konva-canvas/remembered-map-model';
import { RememberedMapStore } from '../src/experiments/konva-canvas/remembered-map-store';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import { MAX_PHYSICAL_PORT_ROWS } from '../src/experiments/konva-canvas/card-footprint';

const key = (name: string) => localNodeKey(name);
const layout = () => ({ cards: new Map([[key('Alpha'), { x: 12.25, y: -8, pinned: true }], [key('beta'), { x: 4, y: 5, pinned: false }]]),
  camera: { cx: 100, cy: -50, scale: 0.8 } });
const doc = (cards: unknown[] = []) => JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards });
const area = (id: string, changes: Partial<Omit<LayoutArea, 'id'>> = {}): LayoutArea => ({
  id, label: 'Gallery', colour: 'teal', x: -80, y: -48, width: 80, height: 48, ...changes
});
const areaDoc = (areas: unknown) => JSON.stringify({ format: 'nodel-topology-layout', version: 3, cards: [], areas });
const legacyGeometry = { version: 1, family: 'corridor', elbow: 'spline',
  source: { side: 'right', point: { x: 0, y: 0 } }, target: { side: 'left', point: { x: 100, y: 0 } },
  sourceLead: { x: 8, y: 0 }, targetLead: { x: 92, y: 0 }, bends: [] } as const;

describe('portable layout codec', () => {
  it('round-trips retained and pending operator layout with canonical stable ordering', () => {
    const value = layout();
    const raw = encodePortableLayout(value, '/topology-canvas.html');
    expect(raw).toBe(encodePortableLayout({ ...value, cards: new Map([...value.cards].reverse()) }, '/topology-canvas.html'));
    expect(decodePortableLayout(raw)).toEqual({ ok: true, layout: value, sourcePage: '/topology-canvas.html' });
    expect(raw).not.toMatch(/binding|endpoint|address|status|graph|password|secret/i);
  });

  it('rejects malformed and unsupported documents, unknown fields and duplicate canonical keys', () => {
    expect(decodePortableLayout('{')).toMatchObject({ ok: false, error: 'malformed' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 8, cards: [] })))
      .toMatchObject({ ok: false, error: 'unsupported-version' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: [], data: 'https://example.test' })))
      .toMatchObject({ ok: false, error: 'malformed' });
    const card = { key: key('Alpha'), x: 0, y: 0, pinned: false };
    expect(decodePortableLayout(doc([card, card]))).toMatchObject({ ok: false, error: 'duplicate-identity' });
    expect(decodePortableLayout(doc([{ ...card, key: 'node:ALPHA' }]))).toMatchObject({ ok: false, error: 'invalid-identity' });
  });

  it('leaves area-free v2 export unchanged and requires areas only in v3', () => {
    const empty = { cards: new Map() };
    expect(encodePortableLayout({ ...empty, areas: new Map() })).toBe(`${doc()}\n`);
    expect(decodePortableLayout(doc())).toEqual({ ok: true, layout: empty });
    expect(decodePortableLayout(areaDoc([]).replace('"version":3', '"version":2'))).toEqual({ ok: false, error: 'malformed' });
    expect(decodePortableLayout(doc().replace('"version":2', '"version":3'))).toEqual({ ok: false, error: 'malformed' });
    expect(decodePortableLayout(areaDoc([]))).toEqual({ ok: true, version: 3, layout: empty });
    expect(decodePortableLayout(areaDoc({}))).toEqual({ ok: false, error: 'invalid-area' });
    expect(decodePortableLayout(areaDoc([]).replace('"areas":[]', '"areas":[],"unexpected":0'))).toEqual({ ok: false, error: 'malformed' });
  });

  it('round-trips v3 in stable area ID order with every existing file section', async () => {
    const ownerKey = key('Alpha'), targetKey = key('beta');
    const fingerprint = `sha256:${'d'.repeat(64)}`;
    const areas = new Map([['z', area('z')], ['A', area('A', { colour: 'amber' })]]);
    const value: RememberedLayout = { ...layout(), areas,
      sizes: new Map([[ownerKey, { mode: 'custom', rows: 24 }]]),
      pendingRoutes: new Map([[fingerprint, { ownerKey, targetKey, geometry: legacyGeometry }]]),
      pendingRepresentations: new Map([[fingerprint, { ownerKey, targetKey, representation: 'flag' }]]) };
    const raw = await encodePortableLayoutAsync(value, '/topology-canvas.html', 'routed');
    expect(raw).toBe(encodePortableLayout({ ...value, areas: new Map([...areas].reverse()) }, '/topology-canvas.html', 'routed'));
    expect(decodePortableLayout(raw)).toEqual({ ok: true, version: 3, layout: value, sourcePage: '/topology-canvas.html', wireStyle: 'routed' });
    const parsed = JSON.parse(raw) as { areas: LayoutArea[] };
    expect(parsed.areas.map(row => row.id)).toEqual(['A', 'z']);
    expect(decodePortableLayout(raw.replace('"routed"', '"direct"'))).toEqual({ ok: false, error: 'invalid-preference' });
    expect(decodePortableLayout(JSON.stringify({ ...parsed, cards: [] }))).toEqual({ ok: false, error: 'invalid-preference' });
  });

  it('rejects duplicate area IDs, escaped duplicate properties, and invalid rows atomically', () => {
    const valid = area('valid');
    expect(decodePortableLayout(areaDoc([valid, { ...valid, label: 'Other' }]))).toEqual({ ok: false, error: 'duplicate-area-id' });
    expect(decodePortableLayout(areaDoc([valid]).replace('"label":', '"l\\u0061bel":"Other","label":')))
      .toEqual({ ok: false, error: 'malformed' });
    for (const changes of [{ id: '' }, { label: ' ' }, { label: ' padded ' }, { label: 'a'.repeat(129) }, { label: '\ud800' },
      { label: 'unsafe\u202e' }, { label: 'line\nwrap' }, { colour: 'orange' }, { width: 79 }, { height: 47 },
      { width: Infinity }, { x: 1_000_000 }, { y: 1_000_000 }, { extra: 'unknown' }]) {
      expect(decodePortableLayout(areaDoc([valid, { ...area('invalid'), ...changes }]))).toEqual({ ok: false, error: 'invalid-area' });
    }
    expect(() => encodePortableLayout({ cards: new Map(), areas: new Map([['different', valid]]) })).toThrow('Invalid layout area');
  });

  it('enforces the durable area row and UTF-8 byte limits independently', () => {
    const { areas: max, areaBytes } = REMEMBERED_MAP_LIMITS;
    const rows = Array.from({ length: max }, (_, i) => area(`area_${i}`));
    expect(decodePortableLayout(areaDoc(rows))).toMatchObject({ ok: true });
    const extraRows = [...rows, area('overflow')];
    expect(decodePortableLayout(areaDoc(extraRows))).toEqual({ ok: false, error: 'too-many-areas' });
    expect(() => encodePortableLayout({ cards: new Map(), areas: new Map(extraRows.map(row => [row.id, row])) })).toThrow('Too many areas');

    const wide = rows.map(({ id }) => area(id.padEnd(64, '_'), { label: '界'.repeat(128) }));
    const bytes = wide.reduce((sum, row) => sum + rememberedRowBytes(row.id, JSON.stringify(row)), 0);
    expect(bytes).toBeGreaterThan(areaBytes);
    expect(decodePortableLayout(areaDoc(wide))).toEqual({ ok: false, error: 'area-byte-limit-exceeded' });
    expect(() => encodePortableLayout({ cards: new Map(), areas: new Map(wide.map(row => [row.id, row])) })).toThrow('Areas exceed size limit');
  });

  it('rejects duplicate JSON properties at every depth, including escaped spellings', () => {
    const id = key('Alpha');
    const valid = `"format":"nodel-topology-layout","version":1,"cards":[{"key":${JSON.stringify(id)},"x":0,"y":0,"pinned":false}]`;
    expect(decodePortableLayout(`{${valid},"for\\u006dat":"nodel-topology-layout"}`)).toMatchObject({ ok: false, error: 'malformed' });
    expect(decodePortableLayout(`{"format":"nodel-topology-layout","version":1,"cards":[{"key":${JSON.stringify(id)},"k\\u0065y":${JSON.stringify(id)},"x":0,"y":0,"pinned":false}]}`))
      .toMatchObject({ ok: false, error: 'malformed' });
    expect(decodePortableLayout(`{"format":"nodel-topology-layout","version":1,"cards":[],"camera":{"cx":0,"c\\u0078":0,"cy":0,"scale":1}}`))
      .toMatchObject({ ok: false, error: 'malformed' });
  });

  it('exports a near-limit retained layout compactly and can reimport every card', () => {
    const rows = Array.from({ length: 4096 }, (_, index) => ({
      key: `simple:${'a'.repeat(440)}${index}`,
      x: index,
      y: 0,
      pinned: false
    }));
    const imported = doc(rows);
    expect(new TextEncoder().encode(imported).byteLength).toBeLessThanOrEqual(PORTABLE_LAYOUT_MAX_BYTES);
    const prettyExport = `${JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: rows }, null, 2)}\n`;
    expect(new TextEncoder().encode(prettyExport).byteLength).toBeGreaterThan(REMEMBERED_MAP_LIMITS.layoutBytes);
    const decoded = decodePortableLayout(imported);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const exported = encodePortableLayout(decoded.layout);
    expect(new TextEncoder().encode(exported).byteLength).toBeLessThanOrEqual(PORTABLE_LAYOUT_MAX_BYTES);
    const roundTrip = decodePortableLayout(exported);
    expect(roundTrip).toEqual(decoded);
  });

  it('exports and reimports two merged imports at the durable row budget with a maximum-length source path', () => {
    const sourcePage = `/${'p'.repeat(REMEMBERED_MAP_LIMITS.pathnameUnits - 1)}`;
    const importRows = (start: number) => Array.from({ length: 2048 }, (_, offset) => ({
      key: `simple:${'a'.repeat(471)}${start + offset}`,
      x: 0,
      y: 0,
      pinned: true
    }));
    const decodeImport = (rows: ReturnType<typeof importRows>) => decodePortableLayout(JSON.stringify({
      format: 'nodel-topology-layout', version: 2, sourcePage, cards: rows
    }));
    const first = decodeImport(importRows(0));
    const second = decodeImport(importRows(2048));
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const merged = new Map([...first.layout.cards, ...second.layout.cards]);
    expect(merged.size).toBe(4096);
    const durableBytes = [...merged].reduce((total, [identity, position]) =>
      total + rememberedRowBytes(identity, JSON.stringify(position)), 0);
    expect(durableBytes).toBeLessThanOrEqual(REMEMBERED_MAP_LIMITS.layoutBytes);

    const exported = encodePortableLayout({ cards: merged }, sourcePage);
    const exportBytes = new TextEncoder().encode(exported).byteLength;
    expect(exportBytes).toBeGreaterThan(REMEMBERED_MAP_LIMITS.layoutBytes);
    expect(exportBytes).toBeLessThanOrEqual(PORTABLE_LAYOUT_MAX_BYTES);
    expect(decodePortableLayout(exported)).toEqual({ ok: true, layout: { cards: merged }, sourcePage });
  });

  it('rejects non-finite/out-of-world coordinates, invalid camera, source URLs and oversize input', () => {
    const id = key('Alpha');
    expect(decodePortableLayout(doc([{ key: id, x: Number.NaN, y: 0, pinned: true }]))).toMatchObject({ ok: false, error: 'invalid-position' });
    expect(decodePortableLayout(doc([{ key: id, x: 1_000_001, y: 0, pinned: true }]))).toMatchObject({ ok: false, error: 'invalid-position' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: [], camera: { cx: 0, cy: 0, scale: 0 } })))
      .toMatchObject({ ok: false, error: 'invalid-camera' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 2, sourcePage: 'https://example.test', cards: [] })))
      .toMatchObject({ ok: false, error: 'invalid-source' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 2, sourcePage: '//example.test/path', cards: [] })))
      .toMatchObject({ ok: false, error: 'invalid-source' });
    expect(decodePortableLayout(' '.repeat(PORTABLE_LAYOUT_MAX_BYTES + 1))).toMatchObject({ ok: false, error: 'too-large' });
    expect(() => encodePortableLayout({ cards: new Map([[id, { x: Infinity, y: 0, pinned: false }]]) })).toThrow();
  });

  it('rejects card-count limits before any merge can run', () => {
    const rows = Array.from({ length: 4097 }, (_, i) => ({ key: key(`Name${i}`), x: i, y: 0, pinned: false }));
    expect(decodePortableLayout(doc(rows))).toMatchObject({ ok: false, error: 'too-many-cards' });
  });

  it('round-trips more than 512 manual sizes and validates file-only legacy style metadata', async () => {
    const sizes = new Map(Array.from({ length: 900 }, (_, i) => [key(`Size${i}`), { mode: i % 2 ? 'expand' as const : 'compact' as const, ...(i % 2 ? {} : { compactRows: { left: i % 16, right: i % 16 } }) }]));
    const cards = new Map([...sizes.keys()].map(key => [key, { x: 0, y: 0, pinned: false }]));
    const raw = await encodePortableLayoutAsync({ cards, sizes }, '/topology.html', 'curved');
    const decoded = decodePortableLayout(raw);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.layout.sizes?.size).toBe(900);
    expect(decoded.wireStyle).toBe('curved');
    expect(encodePortableLayout(decoded.layout, decoded.sourcePage, decoded.wireStyle)).toBe(raw);
    expect(decodePortableLayout(raw.replace('"curved"', '"direct"'))).toEqual({ ok: false, error: 'invalid-preference' });
    expect(decodePortableLayout(JSON.stringify({ ...JSON.parse(raw) as object, styles: [] }))).toEqual({ ok: false, error: 'malformed' });
  });

  it('round-trips a large merged retained layout, route and size envelope without truncation', () => {
    const cards = new Map(Array.from({ length: 4096 }, (_, i) => [`simple:${'x'.repeat(440)}${i}`, { x: i, y: -i, pinned: i % 2 === 0 }] as const));
    const geometry = { version: 1 as const, family: 'corridor' as const,
      source: { side: 'right' as const, point: { x: 0, y: 0 } }, target: { side: 'left' as const, point: { x: 100, y: 0 } },
      sourceLead: { x: 8, y: 0 }, targetLead: { x: 92, y: 0 }, bends: [] };
    const pendingRoutes = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.routes }, (_, i) => [`sha256:${i.toString(16).padStart(64, '0')}`, { ownerKey: key('Owner'), targetKey: key('Target'), geometry }] as const));
    const position = cards.values().next().value!;
    const placements = new Map([...Array.from(cards).slice(2), [key('Owner'), position], [key('Target'), position]]);
    const sizes = new Map([...placements.keys()].map((id, i) => [id, { mode: i % 2 ? 'expand' as const : 'compact' as const, ...(i % 2 ? {} : { compactRows: { left: i % 16, right: i % 16 } }) }]));
    const raw = encodePortableLayout({ cards: placements, sizes, pendingRoutes });
    expect(new TextEncoder().encode(raw).byteLength).toBeGreaterThan(REMEMBERED_MAP_LIMITS.routeBytes);
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(PORTABLE_LAYOUT_MAX_BYTES);
    const decoded = decodePortableLayout(raw);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.layout.cards.size).toBe(4096);
    expect(decoded.layout.sizes?.size).toBe(4096);
    expect(decoded.layout.pendingRoutes?.size).toBe(REMEMBERED_MAP_LIMITS.routes);
  });

  it('rejects a size without a corresponding placement on import and export', () => {
    const cards = new Map([[key('Present'), { x: 0, y: 0, pinned: true }]]);
    const good = encodePortableLayout({ cards });
    const sizes = [{ key: key('Absent'), mode: 'compact' as const, compactRows: { left: 0, right: 1 } }];
    expect(decodePortableLayout(JSON.stringify({ ...JSON.parse(good) as object, sizes }))).toEqual({ ok: false, error: 'invalid-preference' });
    expect(() => encodePortableLayout({ cards, sizes: new Map([[sizes[0]!.key, { mode: 'compact' }]]) })).toThrow('missing card placement');
  });

  it('strictly round-trips Custom row requests and rejects duplicate fields and unsafe bounds', () => {
    const id = key('Custom');
    const cards = new Map([[id, { x: 0, y: 0, pinned: false }]]);
    const encoded = encodePortableLayout({ cards, sizes: new Map([[id, { mode: 'custom', rows: 24 }]]) });
    expect(decodePortableLayout(encoded)).toMatchObject({ ok: true, layout: { sizes: new Map([[id, { mode: 'custom', rows: 24 }]]) } });
    const root = JSON.parse(encoded) as { sizes: Array<Record<string, unknown>> };
    root.sizes[0]!.rows = MAX_PHYSICAL_PORT_ROWS + 1;
    expect(decodePortableLayout(JSON.stringify(root))).toMatchObject({ ok: false, error: 'invalid-preference' });
    const duplicate = encoded.replace('"rows":24', '"rows":24,"rows":24');
    expect(decodePortableLayout(duplicate)).toMatchObject({ ok: false, error: 'malformed' });
    expect(() => encodePortableLayout({ cards, sizes: new Map([[id, { mode: 'custom', rows: 1.25 }]]) })).toThrow();
  });

  it('uses Web Crypto and the plain-HTTP fallback for identical SHA-256 fingerprints', async () => {
    const bytes = new TextEncoder().encode('abc');
    expect(await sha256Hex(bytes)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try { expect(await sha256Hex(bytes)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'); }
    finally { Object.defineProperty(globalThis, 'crypto', { configurable: true, value: original }); }
    const identity = { ownerKey: key('Owner'), kind: 'action' as const, aliasKey: localNodeKey('Power'), targetKey: key('Target'), endpointKey: localNodeKey('Switch') };
    expect(await portableRouteFingerprint(identity)).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  it('exports accepted route geometry under a digest and retains no canonical alias or endpoint strings', async () => {
    const identity = { ownerKey: key('Owner'), kind: 'action' as const, aliasKey: localNodeKey('Power'), targetKey: key('Target'), endpointKey: localNodeKey('Switch') };
    const id = routeAssignmentKey(identity);
    const geometry = { version: 1 as const, family: 'corridor' as const,
      source: { side: 'right' as const, point: { x: 0, y: 0 } }, target: { side: 'left' as const, point: { x: 100, y: 0 } },
      sourceLead: { x: 8, y: 0 }, targetLead: { x: 92, y: 0 }, bends: [] };
    const route = { ...identity, geometry };
    const position = { x: 0, y: 0, pinned: false };
    await expect(encodePortableLayoutAsync({ cards: new Map(), routes: new Map([[id, route]]) })).rejects.toThrow('missing card placement');
    const raw = await encodePortableLayoutAsync({ cards: new Map([[route.ownerKey, position], [route.targetKey, position]]), routes: new Map([[id, route]]) });
    expect(raw).not.toContain(identity.aliasKey);
    expect(raw).not.toContain(identity.endpointKey);
    const decoded = decodePortableLayout(raw);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.layout.pendingRoutes?.size).toBe(1);
    expect([...decoded.layout.pendingRoutes!.keys()][0]).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(decodePortableLayout(JSON.stringify({ ...JSON.parse(raw) as object, cards: [] }))).toEqual({ ok: false, error: 'invalid-preference' });
  });

  it('exports changed pending geometry exactly once for the same fingerprint and endpoint pair', async () => {
    const identity = { ownerKey: key('Owner'), kind: 'action' as const, aliasKey: localNodeKey('Power'), targetKey: key('Target'), endpointKey: localNodeKey('Switch') };
    const fingerprint = await portableRouteFingerprint(identity);
    const geometry = { version: 1 as const, family: 'corridor' as const,
      source: { side: 'right' as const, point: { x: 0, y: 0 } }, target: { side: 'left' as const, point: { x: 100, y: 0 } },
      sourceLead: { x: 8, y: 0 }, targetLead: { x: 92, y: 0 }, bends: [] };
    const position = { x: 0, y: 0, pinned: false };
    const cards = new Map([[identity.ownerKey, position], [identity.targetKey, position], [key('Other'), position]]);
    const routes = new Map([[routeAssignmentKey(identity), { ...identity, geometry }]]);
    const updated = { ownerKey: identity.ownerKey, targetKey: identity.targetKey, geometry: { ...geometry, cornerRadius: 4 as const } };
    const raw = await encodePortableLayoutAsync({ cards, routes, pendingRoutes: new Map([[fingerprint, updated]]) });
    expect(decodePortableLayout(raw)).toMatchObject({ ok: true, layout: { pendingRoutes: new Map([[fingerprint, updated]]) } });
    const contradicting = await encodePortableLayoutAsync({ cards, routes, pendingRoutes: new Map([[fingerprint, { ...updated, targetKey: key('Other') }]]) });
    expect(decodePortableLayout(contradicting)).toMatchObject({ ok: true, layout: { pendingRoutes: new Map([[fingerprint, { ...updated, geometry }]]) } });
  });

  it('rejects malformed preference rows, duplicate fingerprints and oversized merged exports', () => {
    const bad = JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: [], routes: [{ fingerprint: 'sha256:bad', ownerKey: key('A'), targetKey: key('B'), geometry: {} }] });
    expect(decodePortableLayout(bad)).toMatchObject({ ok: false, error: 'invalid-preference' });
    expect(() => encodePortableLayout({ cards: new Map(), sizes: new Map(Array.from({ length: 4097 }, (_, i) => [key(`Huge${i}`), { mode: 'expand' as const }])) })).toThrow();
    const duplicate = JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards: [], routes: [
      { fingerprint: `sha256:${'b'.repeat(64)}`, ownerKey: key('A'), targetKey: key('B'), geometry: {} },
      { fingerprint: `sha256:${'b'.repeat(64)}`, ownerKey: key('A'), targetKey: key('B'), geometry: {} }
    ] });
    expect(decodePortableLayout(duplicate)).toMatchObject({ ok: false, error: 'invalid-preference' });
  });

  it('keeps imported hints inert and re-exports them with card edits after reload, even with matching live assignments', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(window.location.pathname), adapter);
    const ownerKey = key('Alpha'), targetKey = key('Beta');
    const event = { ownerKey, targetKey, kind: 'event' as const, alias: 'Remote alarm', endpoint: 'Raised' };
    const identity = canonicalRouteIdentity(event)!;
    const digest = await portableRouteFingerprint(identity);
    const pendingRoutes = new Map([[digest, { ownerKey, targetKey, geometry: legacyGeometry }]]);
    const pendingRepresentations = new Map([[digest, { ownerKey, targetKey, representation: 'branch' as const }]]);
    const legacy = { ...layout(), pendingRoutes, pendingRepresentations };
    const imported = decodePortableLayout(encodePortableLayout(legacy));
    if (!imported.ok) throw new Error(imported.error);
    const signal = new AbortController().signal;
    const view = new RememberedViewState(), reloaded = new RememberedViewState();
    try {
      await store.read();
      expect(await store.commit(0, { cards: new Map([[ownerKey, { key: ownerKey, name: 'Alpha', lastSeenAt: 1 }],
        [targetKey, { key: targetKey, name: 'Beta', lastSeenAt: 1 }]]), assignments: new Map([[assignmentKey(event), event]]) }))
        .toMatchObject({ status: 'committed' });
      await view.read(signal, adapter);
      expect(await view.apply(view.version, imported.layout)).toMatchObject({ status: 'committed' });
      expect(view.snapshot()).toEqual(legacy);
      const moved = { x: 77, y: 11, pinned: false };
      expect(await view.commitLayout({ positions: new Map([[ownerKey, moved]]) }, () => true)).toMatchObject({ status: 'committed' });
      view.publishPositions(new Map([[ownerKey, moved]]), false);
      expect(view.snapshot()).toEqual({ ...legacy, cards: new Map(legacy.cards).set(ownerKey, moved) });
      await reloaded.read(signal, adapter);
      expect(decodePortableLayout(await encodePortableLayoutAsync(reloaded.snapshot()))).toEqual({ ok: true, layout: view.snapshot() });
    } finally { view.dispose(); reloaded.dispose(); }
  });

  it('publishes the durable coalesced import without collapsing different payloads or trusting fabricated references', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(window.location.pathname), adapter);
    const ownerKey = key('Alpha'), targetKey = key('Beta'), other = key('Other');
    const identity = canonicalRouteIdentity({ ownerKey, targetKey, kind: 'action', alias: 'Power', endpoint: 'On' })!;
    const representation = rememberRepresentation(identity, 'flag');
    const legacy = { ...layout(), cards: new Map(layout().cards).set(other, { x: 2, y: 3, pinned: false }),
      routes: new Map([[routeAssignmentKey(identity), { ...identity, geometry: legacyGeometry }]]),
      representations: new Map([[routeFingerprintInput(identity), representation]]) };
    await store.read();
    expect(await store.mergeLayout(0, legacy)).toEqual({ status: 'committed', revision: 1 });
    const exported = await encodePortableLayoutAsync(legacy);
    const backup = decodePortableLayout(exported);
    if (!backup.ok) throw new Error(backup.error);
    const fingerprint = representation.fingerprint;
    const view = new RememberedViewState();
    try {
      await view.read(new AbortController().signal, adapter);
      const pendingRoute = { ownerKey, targetKey, geometry: { ...legacyGeometry, cornerRadius: 4 as const } };
      const pendingRepresentation = { ownerKey, targetKey, representation: 'trunk' as const };
      const different = { ...backup.layout, pendingRoutes: new Map([[fingerprint, pendingRoute]]),
        pendingRepresentations: new Map([[fingerprint, pendingRepresentation]]) };
      expect(await view.apply(view.version, different)).toMatchObject({ status: 'committed' });
      const withDifferent = { ...legacy, pendingRoutes: different.pendingRoutes, pendingRepresentations: different.pendingRepresentations };
      expect(view.snapshot()).toEqual(withDifferent);

      const forged = { ...backup.layout, pendingRepresentations: new Map([[fingerprint, { ...pendingRepresentation, targetKey: other, representation: 'flag' as const }]]) };
      expect(await view.apply(view.version, forged)).toEqual({ status: 'failed', warning: { section: 'pendingRepresentations', code: 'invalid' } });
      expect(view.snapshot()).toEqual(withDifferent);
      expect((await store.read()).layout).toEqual(withDifferent);

      const beforeRemoval = view.version;
      expect(await view.apply(beforeRemoval, backup.layout)).toMatchObject({ status: 'committed' });
      expect(view.version).toBe(beforeRemoval + 1);
      expect(view.snapshot()).toEqual(legacy);
      expect((await store.read()).layout).toEqual(legacy);
      expect(await encodePortableLayoutAsync(view.snapshot())).toBe(exported);

      // Route imports already allow an opaque digest with mismatched references.
      // It is not an exact duplicate and must not replace the accepted export.
      const unrelatedRoute = { ownerKey, targetKey: other, geometry: legacyGeometry };
      expect(await view.apply(view.version, { ...backup.layout, pendingRoutes: new Map([[fingerprint, unrelatedRoute]]) })).toMatchObject({ status: 'committed' });
      expect(view.snapshot().pendingRoutes?.get(fingerprint)).toEqual(unrelatedRoute);
      expect(await encodePortableLayoutAsync(view.snapshot())).toBe(exported);
    } finally { view.dispose(); }
  });

  it('exports a geometry-free legacy choice by its existing fingerprint and preserves strict validation', async () => {
    const ownerKey = key('Alpha'), targetKey = key('Beta'), event = { ownerKey, targetKey, kind: 'event' as const, alias: 'SecretAlias', endpoint: 'SecretEndpoint' };
    const identity = canonicalRouteIdentity(event)!;
    const row = rememberRepresentation(identity, 'flag'), id = routeFingerprintInput(identity);
    expect(row.fingerprint).toBe(await portableRouteFingerprint(identity));
    const raw = await encodePortableLayoutAsync({ ...layout(), representations: new Map([[id, row]]) });
    expect(raw).not.toMatch(/SecretAlias|SecretEndpoint|secretalias|secretendpoint|geometry|pendingRepresentations/u);
    const decoded = decodePortableLayout(raw);
    if (!decoded.ok) throw new Error(decoded.error);
    const pending = decoded.layout.pendingRepresentations;
    expect(pending).toEqual(new Map([[row.fingerprint, { ownerKey, targetKey, representation: 'flag' }]]));
    expect(encodePortableLayout(decoded.layout)).toBe(raw);
    expect(decodePortableLayout(raw.replace('"flag"', '"inherit"'))).toMatchObject({ ok: false, error: 'invalid-preference' });
    expect(decodePortableLayout(raw.replace(`"${row.fingerprint}":`, `"${row.fingerprint}":{},"${row.fingerprint}":`))).toMatchObject({ ok: false, error: 'malformed' });
  });
});

describe('portable area transactions', () => {
  const makeStore = () => new RememberedMapStore(rememberedMapScope(window.location.pathname), createMemoryRememberedAdapter());
  const fromFile = (raw: string) => {
    const decoded = decodePortableLayout(raw);
    if (!decoded.ok) throw new Error(decoded.error);
    return decoded.layout;
  };

  it('merges by ID without touching unmentioned areas or making observations; identical and empty reimports do not advance durable revision', async () => {
    const store = makeStore();
    const initial = await store.read();
    const keep = area('retain');
    const existing = area('change');
    const imported = area('change', { x: 100 });
    const added = area('new');
    expect(initial.revision).toBe(0);
    expect(await store.mergeLayout(0, fromFile(areaDoc([keep, existing])))).toEqual({ status: 'committed', revision: 1 });
    const incoming = fromFile(areaDoc([imported, added]));
    expect(await store.mergeLayout(1, incoming)).toEqual({ status: 'committed', revision: 2 });
    const saved = await store.read();
    expect(saved.observations).toEqual(initial.observations);
    expect(saved.layout).toEqual({ cards: new Map(), areas: new Map([keep, imported, added].map(row => [row.id, row])) });
    expect(await store.mergeLayout(2, incoming)).toEqual({ status: 'committed', revision: 2 });
    expect(await store.mergeLayout(2, fromFile(areaDoc([])))).toEqual({ status: 'committed', revision: 2 });
    expect(await store.mergeLayout(2, fromFile(doc()))).toEqual({ status: 'committed', revision: 2 });
    expect(await store.read()).toEqual(saved);
    expect(fromFile(await encodePortableLayoutAsync(saved.layout!))).toEqual(saved.layout);
  });

  it('keeps the view revision on an identical v3 reimport with coalesced legacy hints', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(window.location.pathname), adapter);
    const identity = canonicalRouteIdentity({ ownerKey: key('Alpha'), targetKey: key('Beta'), kind: 'action', alias: 'Power', endpoint: 'On' })!;
    const representation = rememberRepresentation(identity, 'flag');
    const saved: RememberedLayout = { ...layout(), areas: new Map([['keep', area('keep')]]),
      routes: new Map([[routeAssignmentKey(identity), { ...identity, geometry: legacyGeometry }]]),
      representations: new Map([[routeFingerprintInput(identity), representation]]) };
    await store.read();
    expect(await store.mergeLayout(0, saved)).toEqual({ status: 'committed', revision: 1 });
    const view = new RememberedViewState();
    try {
      await view.read(new AbortController().signal, adapter);
      const file = await encodePortableLayoutAsync(view.snapshot());
      expect(decodePortableLayout(file)).toMatchObject({ ok: true, version: 3 });
      const before = view.version;
      const omitted = new Map([[representation.fingerprint, null]]);
      expect(await view.apply(before, fromFile(file))).toEqual({ status: 'committed', revision: 1,
        coalescedHints: { pendingRoutes: omitted, pendingRepresentations: omitted } });
      expect(view.version).toBe(before);
      expect(view.snapshot()).toEqual(saved);
    } finally { view.dispose(); }
  });

  it('rejects stale revisions and merged area overflow without saving other sections', async () => {
    const store = makeStore();
    await store.read();
    const full = Array.from({ length: REMEMBERED_MAP_LIMITS.areas }, (_, i) => area(`area_${i}`));
    expect(await store.mergeLayout(0, fromFile(areaDoc(full)))).toEqual({ status: 'committed', revision: 1 });
    const before = await store.read();
    const incoming = fromFile(encodePortableLayout({ ...layout(), areas: new Map([['overflow', area('overflow')]]) }));
    expect(await store.mergeLayout(0, incoming)).toEqual({ status: 'conflict' });
    expect(await store.mergeLayout(1, incoming)).toEqual({ status: 'failed', warning: { section: 'areas', code: 'limit' } });
    expect(await store.read()).toEqual(before);
  });

  it('keeps confirmed area-only layouts in the current snapshot and in a fresh view', async () => {
    const adapter = createMemoryRememberedAdapter();
    const view = new RememberedViewState(), reloaded = new RememberedViewState();
    const signal = new AbortController().signal;
    const incoming = fromFile(areaDoc([area('keep')]));
    try {
      await view.read(signal, adapter);
      expect(await view.apply(view.version, incoming)).toMatchObject({ status: 'committed' });
      expect(view.snapshot()).toEqual(incoming);
      await reloaded.read(signal, adapter);
      expect(fromFile(await encodePortableLayoutAsync(reloaded.snapshot()))).toEqual(incoming);
    } finally { view.dispose(); reloaded.dispose(); }
  });
});

describe('portable layout controls', () => {
  const imported = () => ({ cards: new Map([[key('Alpha'), { x: 9, y: 8, pinned: true }], [key('Pending'), { x: 4, y: 3, pinned: false }]]),
    camera: { cx: 10, cy: 20, scale: 0.7 } });
  const fileSelect = async (input: HTMLInputElement, layout: RememberedLayout) => {
    const file = { size: 1, text: async () => encodePortableLayout(layout, '/another-page.html') };
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[aria-label="Layout merge preview"]')?.textContent).not.toContain('Reading selected layout file'));
  };
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const setDelayedFile = (input: HTMLInputElement, text: Promise<string>) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 1, text: () => text }] });
    input.dispatchEvent(new Event('change'));
  };
  const host = (overrides: Partial<PortableLayoutControlHost> = {}): PortableLayoutControlHost => ({
    sourcePage: '/topology-canvas.html',
    snapshot: () => ({ revision: 7, durable: true, layout: { cards: new Map([[key('Alpha'), { x: 1, y: 2, pinned: false }],
      [key('Unrelated'), { x: 50, y: 60, pinned: true }]]) } }),
    apply: vi.fn(async () => ({ status: 'committed', revision: 8 } as const)),
    ...overrides
  });

  it('shows a source warning and staged merge details, then delegates revision-bound transactional apply', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const target = host();
    createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    await fileSelect(input, imported());
    expect(document.querySelector('[aria-label="Layout merge preview"]')?.textContent).toContain('1 matching placement');
    expect(document.querySelector('[aria-label="Layout merge preview"]')?.textContent).toContain('1 pin change');
    expect(document.querySelector('[aria-label="Layout merge preview"]')?.textContent).toContain('1 unmatched placement');
    expect(document.querySelector('[aria-label="Layout merge preview"]')?.textContent).toContain('different source page');
    expect(document.querySelector('[role=status]')?.textContent).toContain('Nothing has changed yet');
    expect(target.apply).not.toHaveBeenCalled();
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Apply merge')!.click();
    await vi.waitFor(() => expect(target.apply).toHaveBeenCalledTimes(1));
    expect(target.apply).toHaveBeenCalledWith(7, imported());
    expect(document.querySelector('[role=status]')?.textContent).toContain('merge applied');
  });

  it('warns about area privacy and compatibility, lists ID conflicts as text, and only applies after confirmation', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const unsafeMarkup = '<img src=x>'; // Valid plain text, never rendered as markup.
    const previous = area('change', { label: 'Before' });
    const changed = area('change', { label: unsafeMarkup, colour: 'blue', y: 10, width: 100 });
    const same = area('same');
    const added = area('add');
    const retained = area('retain');
    const current = { cards: new Map(), areas: new Map([previous, same, retained].map(row => [row.id, row])) };
    const incoming = { cards: new Map(), areas: new Map([added, changed, same].map(row => [row.id, row])) };
    const target = host({ snapshot: () => ({ revision: 7, durable: true, graphRevision: 12, layout: current }) });
    const root = document.querySelector<HTMLElement>('#root')!;
    createPortableLayoutControls(root, target);
    expect(root.textContent).toContain('Area labels may contain site information');
    expect(root.textContent).toContain('version 3, which older clients cannot open');
    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const preview = root.querySelector<HTMLElement>('[aria-label="Layout merge preview"]')!;
    const conflicts = preview.querySelector<HTMLElement>('[aria-label="Area conflicts"]')!;
    await fileSelect(input, incoming);
    expect(preview.textContent).toContain('Version 3 backup');
    expect(preview.textContent).toContain('Areas: 1 to add; 1 to update; 1 unchanged');
    expect(preview.textContent).toContain('Existing areas not listed in the file will stay');
    expect(conflicts.hidden).toBe(false);
    expect(conflicts.children).toHaveLength(1);
    expect(conflicts.textContent).toContain(`Before → ${unsafeMarkup} (ID change; label, colour, position, size)`);
    expect(conflicts.querySelector('img')).toBeNull();
    expect(target.apply).not.toHaveBeenCalled();
    [...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Cancel import')!.click();
    expect(conflicts.children).toHaveLength(0);
    expect(target.apply).not.toHaveBeenCalled();
    await fileSelect(input, incoming);
    [...preview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply merge')!.click();
    await vi.waitFor(() => expect(target.apply).toHaveBeenCalledExactlyOnceWith(7, incoming, 12));
  });

  it('cancel never mutates layout and a revision conflict never reports success', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const target = host({ apply: vi.fn(async () => ({ status: 'conflict' } as const)) });
    createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    await fileSelect(input, imported());
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel import')!.click();
    expect(target.apply).not.toHaveBeenCalled();
    expect(document.querySelector('[role=status]')?.textContent).toContain('cancelled');
    await fileSelect(input, imported());
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Apply merge')!.click();
    await vi.waitFor(() => expect(target.apply).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[role=status]')?.textContent).toContain('another tab');
  });

  it('blocks import apply without durable storage and still provides an explicit export control', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const target = host({ snapshot: () => ({ revision: 0, layout: { cards: new Map() }, durable: false }) });
    createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = { size: 1, text: async () => encodePortableLayout(imported(), '/another-page.html') };
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[aria-label="Layout merge preview"]')?.hidden).toBe(false));
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Apply merge')?.disabled).toBe(true);
    expect(document.querySelector('[aria-label="Layout merge preview"]')?.textContent).toContain('storage is unavailable');
    expect(target.apply).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLButtonElement>('button')?.textContent).toBe('Export layout');
  });

  it('passes connection hints through apply without style controls or route matching', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const target = host();
    createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
    const ownerKey = key('Alpha'), targetKey = key('Pending'), fingerprint = `sha256:${'b'.repeat(64)}`;
    const backedUp = { ...imported(), pendingRoutes: new Map([[fingerprint, { ownerKey, targetKey, geometry: legacyGeometry }]]),
      pendingRepresentations: new Map([[fingerprint, { ownerKey, targetKey, representation: 'flag' as const }]]) };
    const raw = await encodePortableLayoutAsync(backedUp, '/another-page.html', 'routed');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [{ size: raw.length, text: async () => raw }] });
    input.dispatchEvent(new Event('change'));
    const preview = document.querySelector('[aria-label="Layout merge preview"]');
    await vi.waitFor(() => expect(preview?.textContent).toContain('kept for backup only'));
    expect(preview?.textContent).toContain('legacy wire style in this file is ignored');
    expect(document.querySelector('input[type=checkbox]')).toBeNull();
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply merge')!.click();
    await vi.waitFor(() => expect(target.apply).toHaveBeenCalledExactlyOnceWith(7, backedUp));
  });

  it('ignores a late file read after a newer choice, explicit cancel, or disposal', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const controls = createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, host());
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const preview = document.querySelector<HTMLElement>('[aria-label="Layout merge preview"]')!;
    const lateChoice = deferred<string>();
    setDelayedFile(input, lateChoice.promise);
    expect(preview.hidden).toBe(false);
    expect(preview.textContent).toContain('Reading selected layout file');

    await fileSelect(input, { cards: new Map([[key('Pending'), { x: 7, y: 8, pinned: false }]]) });
    expect(preview.textContent).toContain('0 matching placements');
    lateChoice.resolve(encodePortableLayout({ cards: new Map([[key('Alpha'), { x: 90, y: 91, pinned: true }]]) }));
    await Promise.resolve();
    expect(preview.textContent).toContain('0 matching placements');
    expect(preview.textContent).toContain('1 unmatched placement');

    const cancelledRead = deferred<string>();
    setDelayedFile(input, cancelledRead.promise);
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel import')!.click();
    cancelledRead.resolve(encodePortableLayout({ cards: new Map([[key('Alpha'), { x: 22, y: 33, pinned: true }]]) }));
    await Promise.resolve();
    expect(preview.hidden).toBe(true);
    expect(document.querySelector('[role=status]')?.textContent).toContain('cancelled');

    const disposedRead = deferred<string>();
    setDelayedFile(input, disposedRead.promise);
    controls.dispose();
    disposedRead.resolve(encodePortableLayout({ cards: new Map([[key('Alpha'), { x: 44, y: 55, pinned: true }]]) }));
    await Promise.resolve();
    expect(document.querySelector('[aria-label="Layout merge preview"]')).toBeNull();
  });

  it('uses the optional asynchronous export-only snapshot and reports read failures', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const recovered = { cards: new Map([[key('Recovered'), { x: 31, y: 42, pinned: true }]]) };
    const target = host({ exportLayout: vi.fn(async () => recovered) });
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:portable-layout') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    try {
      createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
      document.querySelector<HTMLButtonElement>('button')!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain('downloaded'));
      expect(target.exportLayout).toHaveBeenCalledTimes(1);
      const fallbackLayout = { cards: new Map([[key('Visible'), { x: 1, y: 2, pinned: true }]]) };
      const fallbackSnapshot = vi.fn(() => ({ layout: fallbackLayout, revision: 7, durable: false }));
      const failing = host({ snapshot: fallbackSnapshot, exportLayout: vi.fn(async () => { throw new Error('offline'); }) });
      document.body.innerHTML = '<div id="root"></div>';
      createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, failing);
      document.querySelector<HTMLButtonElement>('button')!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain('Durable layout could not be read'));
      const fallback = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Export current view only')!;
      expect(fallback.hidden).toBe(false);
      fallback.click();
      expect(fallbackSnapshot).toHaveBeenCalled();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain('Current-view-only layout exported'));
      expect(document.querySelector('[role=status]')?.textContent).toContain('Current-view-only layout exported');
    } finally {
      click.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
    }
  });

  it('labels a partial saved-device recovery in the download and status without changing the portable schema', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const keptArea = area('recovered');
    const recovered = { ...layout(), areas: new Map([[keptArea.id, keptArea]]) };
    const target = host({ exportLayout: vi.fn(async () => ({ ...recovered, partialRecovery: 'invalid-areas' as const })) });
    const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    const create = vi.fn((_blob: Blob) => 'blob:partial-recovery');
    const filenames: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download);
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const controls = createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
    try {
      document.querySelector<HTMLButtonElement>('button')!.click();
      await vi.waitFor(() => expect(filenames).toEqual(['topology-layout-partial-recovery.json']));
      expect(document.querySelector('[role=status]')?.textContent).toBe('Partial recovery layout downloaded. Unreadable saved area data was omitted. Saved data was not changed.');
      const raw = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(create.mock.calls[0]![0]);
      });
      expect(decodePortableLayout(raw)).toEqual({ ok: true, version: 3, sourcePage: target.sourcePage, layout: recovered });
      expect(target.apply).not.toHaveBeenCalled();
    } finally {
      controls.dispose();
      click.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: oldCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: oldRevoke });
    }
  });

  it('re-enables exports when Cancel invalidates a delayed export-before-apply and suppresses stale downloads', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const delayed = deferred<RememberedLayout>();
    const fresh = { cards: new Map([[key('Fresh'), { x: 12, y: 13, pinned: true }]]) };
    const exportLayout = vi.fn().mockImplementationOnce(() => delayed.promise).mockResolvedValue(fresh);
    const target = host({ exportLayout });
    const oldCreate = URL.createObjectURL;
    const oldRevoke = URL.revokeObjectURL;
    const create = vi.fn(() => 'blob:fresh-layout');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    try {
      createPortableLayoutControls(document.querySelector<HTMLElement>('#root')!, target);
      const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
      await fileSelect(input, imported());
      const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Export saved device layout')!;
      const beforeApply = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Export saved device layout before applying')!;
      const cancel = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel import')!;
      beforeApply.click();
      expect(exportButton.disabled).toBe(true);
      expect(beforeApply.disabled).toBe(true);
      cancel.click();
      expect(exportButton.disabled).toBe(false);
      expect(beforeApply.disabled).toBe(false);

      delayed.resolve({ cards: new Map([[key('Stale'), { x: 99, y: 99, pinned: true }]]) });
      await Promise.resolve();
      await Promise.resolve();
      expect(create).not.toHaveBeenCalled();
      exportButton.click();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain('downloaded'));
      expect(exportLayout).toHaveBeenCalledTimes(2);
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: oldCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: oldRevoke });
    }
  });
});

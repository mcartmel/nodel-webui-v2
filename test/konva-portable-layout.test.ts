// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { localNodeKey } from '../src/experiments/konva-canvas/local-graph';
import { rememberedRowBytes } from '../src/experiments/konva-canvas/remembered-map-adapter';
import { decodePortableLayout, encodePortableLayout, PORTABLE_LAYOUT_MAX_BYTES } from '../src/experiments/konva-canvas/portable-layout-codec';
import { createPortableLayoutControls, type PortableLayoutControlHost } from '../src/experiments/konva-canvas/portable-layout-controls';
import { REMEMBERED_MAP_LIMITS, type RememberedLayout } from '../src/experiments/konva-canvas/remembered-map-model';

const key = (name: string) => localNodeKey(name);
const layout = () => ({ cards: new Map([[key('Alpha'), { x: 12.25, y: -8, pinned: true }], [key('beta'), { x: 4, y: 5, pinned: false }]]),
  camera: { cx: 100, cy: -50, scale: 0.8 } });
const doc = (cards: unknown[] = []) => JSON.stringify({ format: 'nodel-topology-layout', version: 1, cards });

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
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 1, cards: [], data: 'https://example.test' })))
      .toMatchObject({ ok: false, error: 'malformed' });
    const card = { key: key('Alpha'), x: 0, y: 0, pinned: false };
    expect(decodePortableLayout(doc([card, card]))).toMatchObject({ ok: false, error: 'duplicate-identity' });
    expect(decodePortableLayout(doc([{ ...card, key: 'node:ALPHA' }]))).toMatchObject({ ok: false, error: 'invalid-identity' });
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
    const prettyExport = `${JSON.stringify({ format: 'nodel-topology-layout', version: 1, cards: rows }, null, 2)}\n`;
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
      format: 'nodel-topology-layout', version: 1, sourcePage, cards: rows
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
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 1, cards: [], camera: { cx: 0, cy: 0, scale: 0 } })))
      .toMatchObject({ ok: false, error: 'invalid-camera' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 1, sourcePage: 'https://example.test', cards: [] })))
      .toMatchObject({ ok: false, error: 'invalid-source' });
    expect(decodePortableLayout(JSON.stringify({ format: 'nodel-topology-layout', version: 1, sourcePage: '//example.test/path', cards: [] })))
      .toMatchObject({ ok: false, error: 'invalid-source' });
    expect(decodePortableLayout(' '.repeat(PORTABLE_LAYOUT_MAX_BYTES + 1))).toMatchObject({ ok: false, error: 'too-large' });
    expect(() => encodePortableLayout({ cards: new Map([[id, { x: Infinity, y: 0, pinned: false }]]) })).toThrow();
  });

  it('rejects card-count limits before any merge can run', () => {
    const rows = Array.from({ length: 4097 }, (_, i) => ({ key: key(`Name${i}`), x: i, y: 0, pinned: false }));
    expect(decodePortableLayout(doc(rows))).toMatchObject({ ok: false, error: 'too-many-cards' });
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
      expect(document.querySelector('[role=status]')?.textContent).toContain('Current-view-only layout exported');
    } finally {
      click.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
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

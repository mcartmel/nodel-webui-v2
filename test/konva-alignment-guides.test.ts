import { describe, expect, it } from 'vitest';
import { AlignmentGuideIndex, resolveAlignmentGuides, type AlignmentHints } from '../src/experiments/konva-canvas/alignment-guides';

const range = { minX: -100, maxX: 100, minY: -100, maxY: 100 };
const moving = { x: 0, y: 0, width: 20, height: 20 };
const indexWith = (...entries: [string, { x: number; y: number; width: number; height: number }][]) => {
  const index = new AlignmentGuideIndex();
  for (const [key, rect] of entries) index.set(key, rect);
  return index;
};

describe('Konva alignment guide geometry', () => {
  it('indexes nearby rectangles in stable order and updates/removes them by key', () => {
    const index = indexWith(['z', { x: 30, y: 0, width: 10, height: 10 }], ['a', { x: 20, y: 0, width: 10, height: 10 }],
      ['far', { x: 1000, y: 0, width: 10, height: 10 }]);
    expect(index.query(moving, 20).entries.map(entry => entry.key)).toEqual(['a', 'z']);
    index.set('a', { x: 200, y: 0, width: 10, height: 10 });
    index.remove('z');
    expect(index.query(moving, 20).entries).toEqual([]);
    expect(index.size).toBe(2);
  });

  it('rejects an overfull nearby query instead of returning a misleading partial candidate set', () => {
    const index = new AlignmentGuideIndex();
    for (let i = 0; i < 4; i++) index.set(`card-${i}`, { x: 21 + i, y: 0, width: 10, height: 10 });
    expect(index.query(moving, 20, 3)).toEqual({ entries: [], complete: false });
  });

  it('allows guides between widgets separated by 160 screen pixels and prunes references outside an optional viewport', () => {
    const index = indexWith(['spaced', { x: 0, y: 180, width: 20, height: 20 }]);
    const visible = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 1, range });
    expect(visible.hints.x).toMatchObject({ key: 'spaced', moving: 'start', reference: 'start' });
    const pruned = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 1, range,
      viewport: { x: -100, y: -100, width: 300, height: 150 } });
    expect(pruned.hints.x).toBeUndefined();
  });

  it('lower-bounds the sorted anchor query past many far-left cards', () => {
    const index = new AlignmentGuideIndex();
    for (let i = 0; i < 2000; i++) index.set(`far-${i}`, { x: -12000 + i * 4, y: 0, width: 2, height: 10 });
    index.set('near', { x: 1, y: 0, width: 20, height: 20 });
    const result = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 1, range });
    expect(result.hints.x?.key).toBe('near');
    expect(result.snapped.x).toBe(1);
  });

  it('does not treat a clamped world-boundary delta as a near raw-pointer match', () => {
    const index = indexWith(['near-boundary', { x: 77, y: 0, width: 20, height: 20 }]);
    const result = resolveAlignmentGuides(index, moving, { x: 500, y: 0 }, { scale: 1, range: { ...range, maxX: 100 } });
    expect(result.clampedRaw.x).toBe(100);
    expect(result.snapped.x).toBe(100);
    expect(result.hints.x).toBeUndefined();
  });

  it('snaps at minimum zoom without spending either budget on 2000 offscreen cards at the same X', () => {
    const index = new AlignmentGuideIndex();
    for (let i = 0; i < 2000; i++) index.set(`offscreen-${i}`, { x: 1, y: 200, width: 20, height: 20 });
    index.set('visible', { x: 1, y: 0, width: 20, height: 20 });
    const result = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 0.125, range, queryLimit: 1,
      viewport: { x: -50, y: -50, width: 100, height: 100 } });
    expect(result.hints.x?.key).toBe('visible');
    expect(result.snapped.x).toBe(1);
  });

  it('still bounds the anchor scan with or without a viewport when X is dense but Y rejects most cards', () => {
    const index = indexWith(['near', { x: 1, y: 0, width: 20, height: 20 }]);
    for (let i = 0; i < 1364; i++) index.set(`far-y-${i}`, { x: 1, y: 200, width: 20, height: 20 });
    const viewport = { x: -50, y: -50, width: 100, height: 300 };
    for (const view of [undefined, viewport]) {
      expect(index.query(moving, 30, 1, view)).toMatchObject({ entries: [{ key: 'near' }], complete: true });
    }
    index.set('one-more', { x: 1, y: 200, width: 20, height: 20 });
    for (const view of [undefined, viewport]) {
      expect(index.query(moving, 30, 1, view)).toEqual({ entries: [], complete: false });
    }
  });

  it('updates the viewport subset when the view or indexed rectangles change', () => {
    const index = indexWith(['edge', { x: 1, y: 50, width: 20, height: 20 }]);
    const viewport = { x: -50, y: -50, width: 100, height: 100 };
    const keysInView = (view = viewport) => index.query(moving, 100, 1, view).entries.map(entry => entry.key);
    expect(keysInView()).toEqual(['edge']);
    expect(keysInView({ ...viewport })).toEqual(['edge']);
    viewport.y--;
    expect(keysInView()).toEqual([]);

    index.set('edge', { x: 1, y: 0, width: 20, height: 20 });
    expect(keysInView()).toEqual(['edge']);
    index.remove('edge');
    expect(keysInView()).toEqual([]);
    index.set('new', { x: 1, y: 0, width: 20, height: 20 });
    expect(keysInView()).toEqual(['new']);
    index.clear();
    expect(keysInView()).toEqual([]);
  });

  it('snaps left/centre/right independently on each axis with 6 CSS px capture scaled to world units', () => {
    const index = indexWith(['centre', { x: 10, y: 10, width: 20, height: 20 }]);
    // At scale 2, a 3-world-unit correction equals the 6 CSS px capture limit.
    const result = resolveAlignmentGuides(index, moving, { x: 7, y: 13 }, { scale: 2, range });
    expect(result.clampedRaw).toEqual({ x: 7, y: 13 });
    expect(result.snapped).toEqual({ x: 10, y: 10 });
    expect(result.hints.x).toMatchObject({ key: 'centre', moving: 'start', reference: 'start' });
    expect(result.hints.y).toMatchObject({ key: 'centre', moving: 'start', reference: 'start' });
  });

  it('includes like-centre anchors, uses deterministic ties, and keeps axes independent', () => {
    const index = indexWith(['z', { x: -3, y: 20, width: 30, height: 20 }], ['a', { x: -3, y: 20, width: 30, height: 20 }]);
    const result = resolveAlignmentGuides(index, moving, { x: 2, y: 0 }, { scale: 1, range });
    expect(result.snapped).toEqual({ x: 2, y: 0 });
    expect(result.hints.x).toMatchObject({ key: 'a', moving: 'center', reference: 'center' });
  });

  it('applies 9 px release hysteresis to a stable prior guide before selecting a closer one', () => {
    const index = indexWith(['held', { x: 8, y: 0, width: 20, height: 20 }], ['closer', { x: 2, y: 0, width: 20, height: 20 }]);
    const previous: AlignmentHints = { x: { key: 'held', moving: 'end', reference: 'end' } };
    const result = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 1, range, previous });
    expect(result.hints.x?.key).toBe('held');
    expect(result.snapped.x).toBe(8);
    const released = resolveAlignmentGuides(index, moving, { x: 0, y: 0 }, { scale: 1, range,
      previous: { x: { ...previous.x!, key: 'gone' } } });
    expect(released.hints.x?.key).toBe('closer');
  });

  it('never jumps to distant cards and reports clamped raw separately when a snap is impossible', () => {
    const distant = indexWith(['distant', { x: 500, y: 0, width: 20, height: 20 }]);
    const none = resolveAlignmentGuides(distant, moving, { x: 200, y: 0 }, { scale: 1, range: { ...range, maxX: 5 } });
    expect(none.clampedRaw).toEqual({ x: 5, y: 0 });
    expect(none.snapped).toEqual(none.clampedRaw);
    expect(none.hints).toEqual({});

    const edge = indexWith(['edge', { x: 11, y: 0, width: 20, height: 20 }]);
    const blocked = resolveAlignmentGuides(edge, moving, { x: 6, y: 0 }, { scale: 1, range: { ...range, maxX: 6 } });
    expect(blocked.clampedRaw.x).toBe(6);
    expect(blocked.snapped.x).toBe(6);
    expect(blocked.hints.x).toBeUndefined();
  });

  it('rejects malformed geometry and invalid scale without inventing a snap', () => {
    const index = indexWith(['target', { x: 20, y: 0, width: 20, height: 20 }]);
    expect(resolveAlignmentGuides(index, { ...moving, width: 0 }, { x: 1, y: 1 }, { scale: 1, range }).snapped).toEqual({ x: 1, y: 1 });
    expect(resolveAlignmentGuides(index, moving, { x: 1, y: 1 }, { scale: 0, range }).hints).toEqual({});
  });
});

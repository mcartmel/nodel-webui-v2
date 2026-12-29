import { describe, expect, it } from 'vitest';
import { cardsIntersecting, handleSelectionKey, normalizedRect, screenRectToWorld, SelectionController } from '../src/experiments/konva-canvas/selection-controller';

describe('Konva selection controller', () => {
  it('keeps pan as default, changes tools without changing membership, and snapshots state', () => {
    const controller = new SelectionController();
    expect(controller.snapshot.tool).toBe('pan');
    controller.selectOne('a'); controller.setTool('select');
    expect(controller.snapshot.selected).toEqual(new Set(['a']));
    expect(controller.snapshot.primary).toBe('a');
  });

  it('supports replace, union, toggle and preserving a selected group until click release', () => {
    const controller = new SelectionController();
    controller.replace(['a', 'b'], 'a');
    controller.clickCard('b'); // caller invokes only on release; this is the collapse point
    expect(controller.snapshot.selected).toEqual(new Set(['b']));
    controller.union(['a', 'c']); controller.toggle('b');
    expect(controller.snapshot.selected).toEqual(new Set(['a', 'c']));
    expect(controller.snapshot.primary).toBe('a');
    expect(controller.snapshot.focused).toBe('b');
  });

  it('snapshots additive marquee membership and restores it on cancellation', () => {
    const controller = new SelectionController();
    controller.replace(['before']);
    expect(controller.beginGesture('marquee', 8, { x: 4, y: 10 }, true)).toBe(true);
    controller.updateGesture(8, { x: 20, y: 3 });
    expect(controller.finishMarquee(9, ['wrong'])).toBe(false);
    expect(controller.cancelGesture(8)).toBe(true);
    expect(controller.snapshot.selected).toEqual(new Set(['before']));
  });

  it('commits marquee hits as replacement or union, and rejects a competing pointer', () => {
    const controller = new SelectionController();
    controller.replace(['old']);
    controller.beginGesture('marquee', 2, { x: 0, y: 0 });
    expect(controller.beginGesture('move', 3, { x: 0, y: 0 })).toBe(false);
    expect(controller.finishMarquee(2, ['new', 'new2'])).toBe(true);
    expect(controller.snapshot.selected).toEqual(new Set(['new', 'new2']));
    controller.beginGesture('marquee', 4, { x: 0, y: 0 }, true);
    controller.finishMarquee(4, ['more']);
    expect(controller.snapshot.selected).toEqual(new Set(['new', 'new2', 'more']));
  });

  it('does not conflate focused inspection with move membership and prunes removed IDs', () => {
    const controller = new SelectionController();
    controller.replace(['moving']); controller.setFocus('inspected');
    expect(controller.snapshot.selected).toEqual(new Set(['moving']));
    expect(controller.snapshot.focused).toBe('inspected');
    controller.removeMissing(new Set(['inspected']));
    expect(controller.snapshot.selected.size).toBe(0);
    expect(controller.snapshot.focused).toBe('inspected');
  });

  it('does not resurrect a removed ID when canceling or committing an additive marquee', () => {
    const controller = new SelectionController();
    for (const cancel of [true, false]) {
      controller.replace(['keep', 'removed']);
      controller.beginGesture('marquee', 5, { x: 0, y: 0 }, true);
      controller.removeMissing(new Set(['keep', 'added']));
      if (cancel) controller.cancelGesture(5); else controller.finishMarquee(5, ['added']);
      expect(controller.snapshot.selected).toEqual(new Set(cancel ? ['keep'] : ['keep', 'added']));
    }
  });

  it('browses focused cards without changing the set and toggles only on Shift+Space in Select', () => {
    const controller = new SelectionController();
    controller.setTool('select'); controller.selectOne('a'); controller.replace(['a']);
    expect(handleSelectionKey(controller, 'ArrowDown', ['a', 'b'])).toEqual({ handled: true, focusId: 'b' });
    expect(controller.snapshot.selected).toEqual(new Set(['a']));
    expect(handleSelectionKey(controller, ' ', ['a', 'b'], true)).toEqual({ handled: true, focusId: 'b' });
    expect(controller.snapshot.selected).toEqual(new Set(['a', 'b']));
    controller.setTool('pan');
    expect(handleSelectionKey(controller, 'ArrowDown', ['a', 'b']).handled).toBe(false);
  });
});

describe('selection world geometry', () => {
  it('normalizes reverse-direction rectangles and intersects only the displayed card body', () => {
    const rect = normalizedRect({ x: 20, y: 30 }, { x: 5, y: 8 });
    expect(rect).toEqual({ left: 5, top: 8, right: 20, bottom: 30 });
    const hits = cardsIntersecting(rect, [
      { id: 'short', body: { left: 8, top: 9, right: 14, bottom: 17 } },
      { id: 'tall', body: { left: 18, top: 22, right: 27, bottom: 50 } },
      // A card label overflow is deliberately absent from the body rectangle.
      { id: 'label-only', body: { left: 30, top: 10, right: 40, bottom: 15 } },
    ]);
    expect(hits).toEqual(['short', 'tall']);
  });

  it('transforms all screen-rectangle corners to world space under translation and non-unit zoom', () => {
    const inverse = ({ x, y }: { x: number; y: number }) => ({ x: (x - 40) / 2, y: (y + 20) / 2 });
    expect(screenRectToWorld({ left: 60, top: 0, right: 100, bottom: 40 }, inverse))
      .toEqual({ left: 10, top: 10, right: 30, bottom: 30 });
  });

  it('uses inclusive edge contact for marquee selection', () => {
    expect(cardsIntersecting({ left: 10, top: 10, right: 20, bottom: 20 }, [
      { id: 'touching', body: { left: 20, top: 12, right: 28, bottom: 18 } },
    ])).toEqual(['touching']);
  });
});

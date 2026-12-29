import { describe, expect, it } from 'vitest';
import { inspectionPan } from '../src/experiments/konva-canvas/inspection-camera';

describe('inspection camera pan', () => {
  it('leaves a visible card in place when it does not overlap a panel', () => {
    expect(inspectionPan(
      { width: 1000, height: 700 },
      { x: 760, y: 80, width: 220, height: 500 },
      { x: 300, y: 180, width: 260, height: 220 },
      { x: 320, y: 220 }
    )).toEqual({ x: 0, y: 0 });
  });

  it('pans left by the minimum clearance for an overlapping right floating panel', () => {
    expect(inspectionPan(
      { width: 1000, height: 700 },
      { x: 760, y: 80, width: 220, height: 500 },
      { x: 650, y: 180, width: 240, height: 220 },
      { x: 670, y: 220 }
    )).toEqual({ x: -154, y: 0 });
  });

  it('pans upward by the minimum clearance for a broad bottom sheet', () => {
    expect(inspectionPan(
      { width: 1000, height: 700 },
      { x: 40, y: 500, width: 920, height: 200 },
      { x: 300, y: 420, width: 260, height: 180 },
      { x: 320, y: 440 }
    )).toEqual({ x: 0, y: -124 });
  });

  it('keeps a normal card inside the viewport with an edge margin', () => {
    expect(inspectionPan(
      { width: 800, height: 600 }, undefined,
      { x: 700, y: 520, width: 160, height: 100 },
      { x: 720, y: 540 }
    )).toEqual({ x: -84, y: -44 });
  });

  it('prioritises the socket when the card cannot fit in the viewport', () => {
    const delta = inspectionPan(
      { width: 180, height: 120 }, undefined,
      { x: -200, y: -300, width: 500, height: 700 },
      { x: -100, y: -250 }
    );
    expect(delta).toEqual({ x: 108, y: 258 });
  });

  it('keeps an oversized-card socket above a narrow bottom sheet at phone dimensions', () => {
    expect(inspectionPan(
      { width: 360, height: 680 },
      { x: 0, y: 355, width: 360, height: 325 },
      { x: -400, y: 100, width: 900, height: 900 },
      { x: 172, y: 395 }
    )).toEqual({ x: 0, y: -54.39999999999998 });
  });

  it('moves an oversized-card socket out of a narrow right-side panel', () => {
    expect(inspectionPan(
      { width: 360, height: 680 },
      { x: 220, y: 80, width: 140, height: 520 },
      { x: -400, y: 100, width: 900, height: 900 },
      { x: 250, y: 300 }
    )).toEqual({ x: -44.400000000000006, y: 0 });
  });

  it('keeps an oversized-card socket in the large unobscured area on desktop', () => {
    expect(inspectionPan(
      { width: 1440, height: 900 },
      { x: 0, y: 520, width: 1440, height: 380 },
      { x: -100, y: 100, width: 1800, height: 1200 },
      { x: 700, y: 700 }
    )).toEqual({ x: 0, y: -204 });
  });

  it('uses the socket when a panel leaves no safe card placement', () => {
    const delta = inspectionPan(
      { width: 500, height: 400 },
      { x: 0, y: 0, width: 500, height: 400 },
      { x: 100, y: 100, width: 250, height: 180 },
      { x: 140, y: 140 }
    );
    expect(delta).toEqual({ x: 110, y: 60 });
  });

  it('returns finite zero movement for unusable geometry', () => {
    expect(inspectionPan(
      { width: Number.NaN, height: 400 }, undefined,
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 20, y: 20 }
    )).toEqual({ x: 0, y: 0 });
    expect(inspectionPan(
      { width: 0, height: 0 }, undefined,
      { x: 0, y: 0, width: 0, height: 0 },
      { x: 0, y: 0 }
    )).toEqual({ x: 0, y: 0 });
  });
});

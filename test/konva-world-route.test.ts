import { describe, expect, it } from 'vitest';
import { createWorldRoutePlan, renderAutomatic, renderCurved, renderRouted } from '../src/experiments/konva-canvas/world-route';

describe('world-space route planning and renderers', () => {
  const input = {
    edgeId: 'detour', source: { point: { x: 0, y: 20 }, side: 'right' as const },
    target: { point: { x: 100, y: 20 }, side: 'left' as const }, leadLength: 10,
    waypoints: [{ x: 30, y: 20 }, { x: 30, y: 80 }, { x: 70, y: 80 }, { x: 70, y: 20 }], clearance: 5,
    reservation: { edgeId: 'detour', fanId: 'fan-1', rank: 2, tracks: [{ from: { x: 30, y: 25 }, to: { x: 70, y: 25 }, clearance: 12 }] }
  };

  it('retains arbitrary ordered detours, a clearance envelope, and accepted reservation data', () => {
    const plan = createWorldRoutePlan(input);
    expect(plan.waypoints).toEqual(input.waypoints);
    expect(plan.sourceLead).toEqual({ x: 10, y: 20 });
    expect(plan.targetLead).toEqual({ x: 90, y: 20 });
    expect(plan.clearanceEnvelope).toEqual({ x: -5, y: 15, width: 110, height: 70 });
    expect(plan.reservation).toEqual(input.reservation);
  });

  it('renders the same socket endpoints and route anchor chain in both styles', () => {
    const plan = createWorldRoutePlan(input);
    const routed = renderRouted(plan);
    const curved = renderCurved(plan);
    for (const curves of [routed, curved]) {
      expect(curves[0]!.start).toEqual(input.source.point);
      expect(curves.at(-1)!.end).toEqual(input.target.point);
      expect(curves.every(({ start, control1, control2, end }) => [start, control1, control2, end]
        .every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)))).toBe(true);
    }
    expect(curved.flatMap(({ start, end }) => [start, end])).toContainEqual({ x: 30, y: 80 });
    expect(routed.length).toBeGreaterThan(curved.length);
  });

  it('validates input geometry and safely handles zero-length spans', () => {
    expect(() => createWorldRoutePlan({ ...input, clearance: -1 })).toThrow(RangeError);
    expect(() => createWorldRoutePlan({ ...input, waypoints: [{ x: Number.NaN, y: 0 }] })).toThrow(RangeError);
    const zero = createWorldRoutePlan({ ...input, source: { point: { x: 1, y: 1 }, side: 'right' }, target: { point: { x: 1, y: 1 }, side: 'left' }, leadLength: 0, waypoints: [] });
    expect(renderRouted(zero).flatMap(({ start, control1, control2, end }) => [start, control1, control2, end])
      .every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  });

  it('keeps per-wire Automatic on the same plan, curving clear links and routing planned detours', () => {
    const detour = createWorldRoutePlan(input);
    const direct = createWorldRoutePlan({ ...input, waypoints: [] });
    expect(renderAutomatic(detour)).toEqual(renderRouted(detour));
    expect(renderAutomatic(direct)).toEqual(renderCurved(direct));
  });
});

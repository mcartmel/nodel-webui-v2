import { describe, expect, it } from 'vitest';
import { approximateLabelBarWidth, detailBand, labelTreatment, overflowControlsVisible, selectedWireIds } from '../src/experiments/konva-canvas/view-preferences';

describe('adaptive detail overflow controls', () => {
  it('uses independent effective-pixel label bands with hysteresis and bounded bar widths', () => {
    expect(labelTreatment('port', .7)).toBe('text');
    expect(labelTreatment('port', .5)).toBe('text');
    expect(labelTreatment('port', .47, 'text')).toBe('text');
    expect(labelTreatment('port', .4, 'text')).toBe('bar');
    expect(labelTreatment('port', .5, 'bar')).toBe('text');
    expect(labelTreatment('port', .2, 'bar')).toBe('omit');
    expect(labelTreatment('title', .35)).toBe('bar');
    expect(labelTreatment('title', .2, 'bar')).toBe('omit');
    expect(labelTreatment('port', .8, 'text', 4)).toBe('bar');
    expect(approximateLabelBarWidth('WWWW', 30, 11)).toBeLessThanOrEqual(30);
    expect(approximateLabelBarWidth('short', 30, 11)).toBeGreaterThan(0);
  });

  it('suppresses tiny overflow affordances at 23% while Full preserves them', () => {
    const band = detailBand(.23, 'detailed');
    expect(band).toBe('overview');
    expect(overflowControlsVisible(band, 'adaptive')).toBe(false);
    expect(overflowControlsVisible(band, 'full')).toBe(true);
  });

  it('refreshes selected-only hit eligibility for newly discovered incident wires', () => {
    const selectedCards = new Set(['controller']);
    const staleIncidentEdges = new Map([['controller', new Set(['existing-wire'])]]);
    const newIncidentEdges = new Map([['controller', new Set(['existing-wire', 'late-wire'])]]);

    expect(selectedWireIds(selectedCards, undefined, staleIncidentEdges).has('late-wire')).toBe(false);
    expect(selectedWireIds(selectedCards, undefined, newIncidentEdges).has('late-wire')).toBe(true);
    expect(selectedWireIds(selectedCards, undefined, newIncidentEdges, new Set(['trace-wire']))).toEqual(new Set(['trace-wire']));
  });
});

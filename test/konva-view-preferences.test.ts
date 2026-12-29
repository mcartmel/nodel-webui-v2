import { describe, expect, it } from 'vitest';
import { AdaptiveLabelBands, adaptiveTitleFontSize, approximateLabelBarWidth, cardEdgeColor, cardStrokeWidth, detailBand, gridDotOpacity, insetCardStroke, labelTreatment, overflowControlsVisible, overviewStripHeight, readViewPreferences, saveViewPreferences, selectedWireIds } from '../src/experiments/konva-canvas/view-preferences';

describe('adaptive detail overflow controls', () => {
  it('persists device display preferences without retaining obsolete routing choices', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); }
    };
    const key = `nodel.konva.view.v1:${location.origin}${location.pathname}`;
    values.set(key, JSON.stringify({ wireVisibility: 'selected', nodeDetail: 'full', routerEngine: 'schematic', connectionRepresentation: 'prefer-trunks' }));
    expect(readViewPreferences(storage)).toEqual({ wireVisibility: 'selected', nodeDetail: 'full' });
    saveViewPreferences({ wireVisibility: 'hidden', nodeDetail: 'adaptive' }, storage);
    expect(JSON.parse(values.get(key)!)).toEqual({ wireVisibility: 'hidden', nodeDetail: 'adaptive' });
  });

  it('interpolates overview borders smoothly and tapers extreme fit scales', () => {
    expect(cardStrokeWidth(1)).toBe(1);
    expect(cardStrokeWidth(.25)).toBe(1.2);
    expect(cardStrokeWidth(.1)).toBe(1.15);
    expect(cardStrokeWidth(.05)).toBe(1);
    expect(cardStrokeWidth(.001)).toBe(1);
    expect(cardStrokeWidth(.175)).toBeGreaterThan(cardStrokeWidth(.1));
    expect(cardStrokeWidth(.175)).toBeLessThan(cardStrokeWidth(.25));
    expect(cardStrokeWidth(2)).toBe(1);
  });

  it('blends each edge channel between 25% and 35%, including across 30%', () => {
    const edgeAt = (scale: number) => cardEdgeColor(scale, [105, 121, 139], [135, 148, 164]);
    expect(edgeAt(.05)).toBe(edgeAt(.25));
    expect(edgeAt(.25)).toBe('rgb(105 121 139)');
    expect(edgeAt(.29)).toBe('rgb(117 132 149)');
    expect(edgeAt(.31)).toBe('rgb(123 137 154)');
    expect(edgeAt(.35)).toBe('rgb(135 148 164)');
    expect(edgeAt(2)).toBe(edgeAt(.35));
  });

  it('fades only the grid continuously to invisible at ten percent', () => {
    expect(gridDotOpacity(1)).toBe(1);
    expect(gridDotOpacity(.75)).toBe(.9);
    expect(gridDotOpacity(.5)).toBe(.65);
    expect(gridDotOpacity(.25)).toBe(.3);
    expect(gridDotOpacity(.1)).toBe(0);
    expect(gridDotOpacity(.05)).toBe(0);
    expect(gridDotOpacity(.375)).toBeGreaterThan(.3);
    expect(gridDotOpacity(.375)).toBeLessThan(.65);
  });

  it.each([1.15, 2.2, 2.5])('continuously clamps a %f px outline to its current shortest side', desired => {
    expect(insetCardStroke(22, 16, desired)).toBe(desired);
    expect(insetCardStroke(0, 12, desired)).toBe(0);
    expect(insetCardStroke(.5, 12, desired)).toBeCloseTo(.11);
    expect(insetCardStroke(12, .5, desired)).toBeCloseTo(.11);
    expect(insetCardStroke(12, .999, desired)).toBeCloseTo(insetCardStroke(12, 1.001, desired), 3);
    const threshold = desired / .22;
    expect(insetCardStroke(20, threshold - .001, desired)).toBeCloseTo(desired, 3);
    expect(insetCardStroke(20, threshold + .001, desired)).toBe(desired);
  });

  it('reserves physical room for a strip after the edge and drops it on subpixel tiles', () => {
    expect(overviewStripHeight(80, 10) / 10).toBeCloseTo(1.6);
    expect(overviewStripHeight(80, 20) / 20).toBeCloseTo(1.02);
    expect(overviewStripHeight(64, 20) / 20).toBeCloseTo(.716);
    expect(overviewStripHeight(80, 100)).toBe(0);
  });
  it('uses progressive effective-pixel label bands, title boost hysteresis, and bounded bar widths', () => {
    expect(labelTreatment('status', .75, 'omit')).toBe('bar');
    expect(labelTreatment('status', .78, 'omit')).toBe('text');
    expect(labelTreatment('status', .7, 'text')).toBe('bar');
    expect(labelTreatment('port', .7)).toBe('text');
    expect(labelTreatment('port', .65, 'omit')).toBe('bar');
    expect(labelTreatment('port', .6, 'text')).toBe('bar');
    expect(labelTreatment('port', .5, 'bar')).toBe('bar');
    expect(labelTreatment('port', .24, 'bar')).toBe('omit');
    expect(adaptiveTitleFontSize(14, .47)).toBe(19);
    expect(adaptiveTitleFontSize(15, .47)).toBe(20);
    expect(adaptiveTitleFontSize(15, .52, 20)).toBe(20);
    expect(adaptiveTitleFontSize(15, .54, 20)).toBe(15);
    expect(adaptiveTitleFontSize(15, .49, 15)).toBe(15);
    expect(labelTreatment('title', .35, 'bar', 100, 20)).toBe('text');
    expect(labelTreatment('title', .24, 'text', 100, 20)).toBe('bar');
    expect(labelTreatment('title', .24, 'bar', 100, 20)).toBe('bar');
    expect(labelTreatment('title', .1, 'bar', 100, 20)).toBe('omit');
    expect(labelTreatment('port', .8, 'text', 4)).toBe('bar');
    expect(approximateLabelBarWidth('WWWW', 30, 11)).toBeLessThanOrEqual(30);
    expect(approximateLabelBarWidth('short', 30, 11)).toBeGreaterThan(0);
  });

  it('shares hysteresis bands with delayed labels and across Full mode at fixed zoom', () => {
    const bands = new AdaptiveLabelBands();
    bands.update(.24);
    bands.update(.63);
    expect(bands.treatment('port', .63, 100, 11)).toBe('bar'); // mounted row
    expect(bands.treatment('port', .63, 100, 11)).toBe('bar'); // delayed/rebound row
    expect(bands.treatment('status', .63, 100, 11)).toBe('bar');

    bands.update(.63); // full mode continues advancing adaptive bands
    expect(bands.treatment('port', .63, 100, 11)).toBe('bar');
    expect(bands.treatment('status', .63, 100, 11)).toBe('bar');
    expect(bands.treatment('title', .63, 100, bands.titleFontSize(15, .63))).toBe('text');

    bands.update(.7);
    expect(bands.treatment('port', .7, 100, 11)).toBe('text');
    expect(bands.treatment('status', .7, 100, 11)).toBe('bar');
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

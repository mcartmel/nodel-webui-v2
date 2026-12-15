import type { WireStyle } from './retained-routing';

export type WholeMapDemand = { connectedCards: number; wires: number; peakTracks: number };
export type WholeMapStyle = Extract<WireStyle, 'routed' | 'curved'>;

const isBusy = ({ connectedCards, wires, peakTracks }: WholeMapDemand) =>
  connectedCards > 32 || wires > 64 || peakTracks > 3;

/** Explicit evaluation may choose either style; progressive discovery may promote once, never oscillate. */
export class WholeMapWirePolicy {
  private effective?: WholeMapStyle;
  private promoted = false;

  evaluate(demand: WholeMapDemand): WholeMapStyle {
    this.effective = isBusy(demand) ? 'routed' : 'curved';
    this.promoted = false;
    return this.effective;
  }

  promoteWhenBusy(demand: WholeMapDemand): WholeMapStyle | undefined {
    if (this.effective !== 'curved' || this.promoted || !isBusy(demand)) return undefined;
    this.effective = 'routed';
    this.promoted = true;
    return this.effective;
  }
}

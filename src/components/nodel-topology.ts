import { mountTopology, type TopologyMount } from '../experiments/konva-canvas/topology-host';

/** Thin host-UI adapter; the topology host owns all activation and session lifecycle. */
export class NodelTopology extends HTMLElement {
  private mount: TopologyMount | undefined;

  connectedCallback() {
    this.mount ??= mountTopology(this);
  }

  disconnectedCallback() {
    this.mount?.dispose();
    this.mount = undefined;
  }
}

if (!customElements.get('nodel-topology')) customElements.define('nodel-topology', NodelTopology);

import type { AddressDecision } from './binding-address-comparison';
import type { BindingHealthState } from './binding-health';
import type { RemoteEnrichmentFailure } from './remote-enrichment';
import type { FixtureEdge, FixtureNode } from './fixture';
import type { PresenceAlert } from './topology-diagnostics';

export type WirePresentationKey = 'historical' | 'fault' | 'wired' | 'transitional' | 'unconfirmed';
export interface WirePresentationRow {
  readonly colour: 'kind' | 'danger';
  readonly pattern: 'solid' | 'dashed' | 'dotted';
  readonly opacity?: { readonly ordinary: number; readonly selected: number };
  readonly faultMarker: boolean;
  readonly label: string;
  readonly explanation: string;
}

export const wireStates = {
  // Keep the longer dashes legible beneath the canvas's composited Adaptive fade.
  historical: { colour: 'kind', pattern: 'dashed', opacity: { ordinary: 0.56, selected: 0.9 }, faultMarker: false, label: 'Historical binding', explanation: 'This assignment is remembered from an earlier configuration; its runtime health is not known.' },
  fault: { colour: 'danger', pattern: 'solid', faultMarker: true, label: 'Binding fault', explanation: 'The owner reported a resolution or missing endpoint failure, or repeated owner reports remained transitional (Resolved or Empty) after the grace period.' },
  wired: { colour: 'kind', pattern: 'solid', faultMarker: false, label: 'Wired', explanation: 'The current binding owner last reported this exact assignment as wired.' },
  transitional: { colour: 'kind', pattern: 'dotted', faultMarker: false, label: 'Wiring not yet confirmed', explanation: 'The owner reported a transitional binding state; wiring is not yet confirmed.' },
  unconfirmed: { colour: 'kind', pattern: 'dotted', faultMarker: false, label: 'Runtime unconfirmed', explanation: 'Runtime wiring status is unknown or not yet checked. A browser or destination failure does not establish a binding fault.' }
} as const satisfies Record<WirePresentationKey, WirePresentationRow>;

export type InspectionKey = 'read' | 'partial' | 'not-inspected' | 'unreachable' | 'invalid-response' | 'identity-unresolved' |
  'invalid-discovery' | 'lookup-failed' | 'no-route' | 'route-blocked' | 'cutoff' | 'inspection-failed' | 'saved-unconfirmed' | 'saved-not-found';
export interface InspectionPresentationRow {
  readonly fill: 'normal' | 'muted';
  readonly label: string;
  readonly explanation: string;
  readonly tooltipLead?: string;
  readonly tooltipSuffix?: string;
}
export const inspectionStates = {
  read: { fill: 'normal', label: 'Inspection complete', explanation: 'The current binding configuration was read successfully.', tooltipLead: 'Inspection succeeded' },
  partial: { fill: 'normal', label: 'Bindings partially loaded', explanation: 'Some current binding configuration was readable; the inspection is incomplete.' },
  'not-inspected': { fill: 'muted', label: 'Not inspected', explanation: 'No current binding inspection is available.' },
  unreachable: { fill: 'muted', label: 'Unreachable', explanation: 'This view could not reach the node; this does not establish that the node is offline.', tooltipSuffix: ' from this view; this does not establish that the node is offline.' },
  'invalid-response': { fill: 'muted', label: 'Invalid response', explanation: 'The response could not be used as binding configuration.' },
  'identity-unresolved': { fill: 'muted', label: 'Identity unresolved', explanation: 'The advertised identity could not be resolved without ambiguity.' },
  'invalid-discovery': { fill: 'muted', label: 'Invalid discovery response', explanation: 'The discovery response was invalid or incomplete.' },
  'lookup-failed': { fill: 'muted', label: 'Lookup failed', explanation: 'The discovery lookup did not complete successfully.' },
  'no-route': { fill: 'muted', label: 'No advertised route', explanation: 'No usable advertised route is available for inspection.' },
  'route-blocked': { fill: 'muted', label: 'Remote route blocked', explanation: 'The advertised route was blocked by a safety or identity policy.' },
  cutoff: { fill: 'muted', label: 'Inspection stopped at cutoff', explanation: 'Inspection stopped at the configured work limit.' },
  'inspection-failed': { fill: 'muted', label: 'Remote inspection failed', explanation: 'The remote binding inspection failed.' },
  'saved-unconfirmed': { fill: 'muted', label: 'Unconfirmed / last seen', explanation: 'Only remembered configuration is available; it has not been confirmed by a current inspection.' },
  'saved-not-found': { fill: 'muted', label: 'Not found in this scan', explanation: 'The remembered node was not found in the latest discovery evidence.' }
} as const satisfies Record<InspectionKey, InspectionPresentationRow>;

export type PresenceKey = 'none' | PresenceAlert;
export interface PresencePresentationRow { readonly outline: 'ordinary' | 'amber' | 'red'; readonly label: string; readonly explanation: string; }
export const presenceStates = {
  none: { outline: 'ordinary', label: 'No discovery alert', explanation: 'No discovery alert is recorded.' },
  unresolved: { outline: 'amber', label: 'Not discovered', explanation: 'This node was not discovered; presence is not confirmed.' },
  missing: { outline: 'amber', label: 'Not seen on last check', explanation: 'This node was not seen during the last check.' },
  lost: { outline: 'red', label: 'No longer discovered', explanation: 'A previously confirmed node was not found on subsequent checks.' }
} as const satisfies Record<PresenceKey, PresencePresentationRow>;

export type HostKey = NonNullable<FixtureNode['hostKind']>;
export interface HostPresentationRow { readonly glyph: 'house' | 'arrow' | 'question'; readonly label: string; }
export const hostStates = {
  local: { glyph: 'house', label: 'Hosted on this page’s Nodel server' },
  remote: { glyph: 'arrow', label: 'Advertised host' },
  unknown: { glyph: 'question', label: 'Host location is unknown' }
} as const satisfies Record<HostKey, HostPresentationRow>;

export const socketStates = {
  local: { fill: 'kind', stroke: 'kind' },
  remote: { fill: 'surface', stroke: 'kind' },
  synthetic: { fill: 'surface', stroke: 'wire' }
} as const satisfies Record<'local' | 'remote' | 'synthetic', { readonly fill: 'kind' | 'surface'; readonly stroke: 'kind' | 'wire' }>;
export type SocketStateKey = keyof typeof socketStates;
export function socketPresentation(state: SocketStateKey, kind?: WireKind) {
  const roles = socketStates[state];
  return { ...roles, ink: roles.stroke === 'wire' ? 'wire' as const : kind ?? 'wire' as const };
}

export type AddressState = AddressDecision['state'];
export type AddressReason = AddressDecision['reason'];
export const addressStates = {
  pending: { label: 'Checking addresses' },
  selected: { label: 'Bindings readable' },
  'no-readable-configuration': { label: 'Inspection unavailable' },
  incomplete: { label: 'Address comparison incomplete' },
  conflict: { label: 'Conflicting configurations' }
} as const satisfies Record<AddressState, { readonly label: string }>;
export const addressReasons = {
  'only-complete': 'one complete binding read', agreement: 'advertised configurations agree', 'no-route': 'no advertised route',
  partial: 'only partial bindings were readable', 'read-failed': 'no complete binding read', 'unsafe-route': 'unsafe advertised route',
  'mixed-content': 'blocked mixed-content route', 'address-limit': 'address limit reached', 'retained-limit': 'retained address evidence limit reached',
  'discovery-limited': 'discovery comparison incomplete', unattempted: 'comparison not finished', 'comparison-limit': 'comparison limit reached',
  'identity-conflict': 'advertised identity conflict', 'configuration-disagreement': 'binding configurations disagree',
  'unresolved-disagreement': 'previous configuration disagreement is unresolved', 'inventory-pending': 'inventory is still pending',
  'lookup-required': 'address lookup required'
} as const satisfies Record<AddressReason, string>;

export const discoveryOutcomeLabels = {
  partial: 'Some bindings could not be read', cutoff: 'Inspection stopped at the discovery limit', unreachable: 'Unreachable during this scan',
  'no-route': 'No advertised route', 'route-blocked': 'Remote route blocked by safety policy', invalid: 'Remote data was invalid',
  'lookup-failed': 'Discovery lookup failed', failed: 'Remote inspection was unsuccessful'
} as const;

const bindingRuntimeCopy = {
  disabled: 'Runtime wiring checks are disabled for this map session. Current runtime state is unconfirmed.',
  reported: 'Last reported runtime state',
  sampleChecked: 'Sample checked',
  caveat: 'This reports wiring state, not action execution or event delivery.'
} as const;

export const mapKeyCopy = {
  title: 'Map key',
  preview: 'Connections, node state and selection',
  fault: 'Faults are based on binding owner evidence (the caller for actions, the subscriber for events), including repeated transitional reports after the grace period. The map does not infer faults from destination availability.',
  selection: 'Selection adds an inner ring; selected traces are emphasised.'
} as const;

type WireKind = NonNullable<FixtureEdge['bindingKind']>;
type WireInkRole = WireKind | 'wire' | 'danger';
export type WireInkPalette = Readonly<Record<WireInkRole, string>>;

export function wireColourRole(colour: WirePresentationRow['colour'], kind?: WireKind): WireInkRole {
  return colour === 'danger' ? colour : kind ?? 'wire';
}

export function wireOpacity(row: WirePresentationRow, selected = false): number {
  return row.opacity?.[selected ? 'selected' : 'ordinary'] ?? 1;
}

const wireKinds = {
  action: { label: 'Action', hue: 'blue', direction: 'caller → target' },
  event: { label: 'Event', hue: 'teal', direction: 'publisher → subscriber' }
} as const satisfies Record<WireKind, { readonly label: string; readonly hue: string; readonly direction: string }>;
const kinds = Object.keys(wireKinds) as WireKind[];
const glyphMarks = { house: '⌂', arrow: '↗', question: '?' } as const satisfies Record<HostPresentationRow['glyph'], string>;

interface MapKeyLine {
  readonly kind: WireKind;
  readonly ink: WireInkRole;
  readonly pattern: WirePresentationRow['pattern'];
  readonly opacity: number;
  readonly arrow?: boolean;
}
export type MapKeySample =
  | { readonly shape: 'lines'; readonly lines: readonly MapKeyLine[]; readonly faultMark?: string }
  | { readonly shape: 'card'; readonly outline: PresencePresentationRow['outline']; readonly fill?: InspectionPresentationRow['fill']; readonly innerRing?: boolean }
  | { readonly shape: 'glyph'; readonly mark: string }
  | { readonly shape: 'sockets'; readonly sockets: readonly { readonly state: Exclude<SocketStateKey, 'synthetic'>; readonly kind: WireKind }[] }
  | { readonly shape: 'count'; readonly value: number };
export interface MapKeyRow {
  readonly keys: readonly string[];
  readonly label: string;
  readonly description: string;
  readonly explanation: string;
  readonly sample: MapKeySample;
}
export interface MapKeyGroup {
  readonly title: string;
  readonly rows: readonly MapKeyRow[];
}

function mapKeyLine(kind: WireKind, row: WirePresentationRow): MapKeyLine {
  return { kind, ink: wireColourRole(row.colour, kind), pattern: row.pattern, opacity: wireOpacity(row) };
}

function mapKeyWireDescription(row: WirePresentationRow): string {
  const hue = row.colour === 'danger' ? 'danger-colour (in standard colours)' : kinds.map(kind => `${kind} ${wireKinds[kind].hue}`).join('/');
  return `${row.opacity ? 'Subdued ' : ''}${row.pattern} ${hue} line${row.faultMarker ? ' with fault mark' : ''}.`;
}

/** The legend projects the same visual roles as the canvas, plus text equivalents. */
export function mapKeyGroups(): readonly MapKeyGroup[] {
  return [
    { title: 'Connections', rows: [
      { keys: ['wired'], label: 'Wired', explanation: wireStates.wired.explanation, description: mapKeyWireDescription(wireStates.wired), sample: { shape: 'lines', lines: kinds.map(kind => mapKeyLine(kind, wireStates.wired)) } },
      { keys: ['unconfirmed', 'transitional'], label: 'Unconfirmed', explanation: `${wireStates.unconfirmed.explanation} ${wireStates.transitional.explanation}`, description: `Dotted ${kinds.map(kind => `${wireKinds[kind].hue} ${kind}`).join('/')} lines.`, sample: { shape: 'lines', lines: kinds.map(kind => mapKeyLine(kind, wireStates.unconfirmed)) } },
      { keys: ['historical'], label: 'Historical', explanation: wireStates.historical.explanation, description: mapKeyWireDescription(wireStates.historical), sample: { shape: 'lines', lines: kinds.map(kind => mapKeyLine(kind, wireStates.historical)) } },
      { keys: ['fault'], label: 'Binding fault', explanation: wireStates.fault.explanation, description: mapKeyWireDescription(wireStates.fault), sample: { shape: 'lines', lines: kinds.map(kind => mapKeyLine(kind, wireStates.fault)), faultMark: '!' } },
      ...kinds.map((kind): MapKeyRow => ({ keys: [kind], label: wireKinds[kind].label, explanation: `${wireKinds[kind].direction}.`, description: `${wireKinds[kind].hue} directional arrow.`, sample: { shape: 'lines', lines: [{ ...mapKeyLine(kind, wireStates.wired), arrow: true }] } }))
    ] },
    { title: 'Nodes', rows: [
      { keys: ['read', 'partial'], label: 'Inspected', explanation: 'All or part of the binding configuration was read', description: 'Normal card fill.', sample: { shape: 'card', fill: 'normal', outline: presenceStates.none.outline } },
      { keys: Object.keys(inspectionStates).filter(key => inspectionStates[key as keyof typeof inspectionStates].fill === 'muted'), label: 'Not inspected', explanation: 'Inspection is pending or unavailable; muted does not mean offline.', description: 'Muted card fill.', sample: { shape: 'card', fill: 'muted', outline: presenceStates.none.outline } },
      { keys: ['unresolved', 'missing'], label: 'Discovery warning', explanation: `${presenceStates.unresolved.explanation} ${presenceStates.missing.explanation}`, description: 'Amber card outline.', sample: { shape: 'card', outline: 'amber' } },
      { keys: ['lost'], label: 'No longer discovered', explanation: presenceStates.lost.explanation, description: 'Red card outline.', sample: { shape: 'card', outline: presenceStates.lost.outline } },
      { keys: ['selection'], label: 'Selected', explanation: mapKeyCopy.selection, description: 'Inner selection ring.', sample: { shape: 'card', outline: presenceStates.none.outline, innerRing: true } },
      { keys: ['fault-count'], label: 'Fault count', explanation: mapKeyCopy.fault, description: 'Binding fault count badge.', sample: { shape: 'count', value: 3 } }
    ] },
    { title: 'Host', rows: Object.entries(hostStates).map(([key, row]) => ({
      keys: [key], label: key === 'local' ? 'This server' : key === 'remote' ? 'Another server' : 'Unknown', explanation: row.label,
      description: `${row.glyph} host glyph.`, sample: { shape: 'glyph', mark: glyphMarks[row.glyph] }
    })) },
    { title: 'Sockets', rows: [
      { keys: ['local-socket'], label: 'Local action or event', explanation: 'A local endpoint is filled with its action or event colour.', description: 'Filled action/event sockets.', sample: { shape: 'sockets', sockets: kinds.map(kind => ({ state: 'local' as const, kind })) } },
      { keys: ['remote-socket'], label: 'Remote binding', explanation: 'A remote binding socket uses an action or event outline around a surface-colour centre.', description: 'Hollow action/event sockets.', sample: { shape: 'sockets', sockets: kinds.map(kind => ({ state: 'remote' as const, kind })) } }
    ] }
  ];
}

export const failureInspectionKeys = {
  'lookup-timeout': 'lookup-failed', 'lookup-transport': 'lookup-failed', 'lookup-invalid-data': 'invalid-discovery',
  'lookup-limited': 'invalid-discovery', 'lookup-interrupted': 'not-inspected', 'no-route': 'no-route', 'policy-blocked': 'route-blocked',
  timeout: 'unreachable', transport: 'unreachable', 'invalid-data': 'invalid-response', 'prepare-failed': 'invalid-response'
} as const satisfies Record<RemoteEnrichmentFailure, InspectionKey>;

const wireStatusKeys = {
  unknown: 'unconfirmed', wired: 'wired', transitional: 'transitional', fault: 'fault'
} as const satisfies Record<BindingHealthState, WirePresentationKey>;

export function wirePresentationKey(historical: boolean, status: BindingHealthState | undefined): WirePresentationKey {
  return historical ? 'historical' : wireStatusKeys[status ?? 'unknown'];
}

export function wirePaintPattern(key: WirePresentationKey, synthetic = false): WirePresentationRow['pattern'] {
  return synthetic && key !== 'historical' ? 'solid' : wireStates[key].pattern;
}

export function wireVisualKey(key: WirePresentationKey): string {
  const row = wireStates[key];
  return `${row.colour}:${row.pattern}:${row.faultMarker ? 'fault' : 'plain'}:${wireOpacity(row)}:${wireOpacity(row, true)}`;
}

export function inspectionPresentation(key: InspectionKey): InspectionPresentationRow { return inspectionStates[key]; }
export function inspectionTooltip(key: InspectionKey, counts?: { readonly set: number; readonly total: number }): string {
  const row = inspectionPresentation(key);
  if (key !== 'read') return `${row.label}${row.tooltipSuffix ?? '.'}`;
  const lead = row.tooltipLead ?? row.label;
  if (!counts) return `${lead}; binding count is unavailable.`;
  const { total, set } = counts;
  const unassigned = total - set;
  const unassignedText = unassigned === 0 ? 'none unassigned' : `${unassigned} unassigned binding${unassigned === 1 ? '' : 's'}`;
  return `${lead}; ${total} configured ${total === 1 ? 'binding' : 'bindings'}, ${unassignedText}.`;
}
export function presencePresentation(key: PresenceKey): PresencePresentationRow { return presenceStates[key]; }
export function hostPresentation(key: HostKey): HostPresentationRow { return hostStates[key]; }
export function addressStateLabel(key: AddressState): string { return addressStates[key].label; }
export function addressReasonLabel(key: AddressReason): string { return addressReasons[key]; }
export function inspectionKeyForFailure(failure: RemoteEnrichmentFailure): InspectionKey { return failureInspectionKeys[failure]; }

export function inspectionKeyForLocalFailure(failure: 'unreachable' | 'identity-unresolved' | 'invalid' | 'not-inspected' | 'queued' | undefined): InspectionKey {
  switch (failure) {
    case 'unreachable': return 'unreachable';
    case 'identity-unresolved': return 'identity-unresolved';
    case 'invalid': return 'invalid-response';
    default: return 'not-inspected';
  }
}

export function inspectionKeyForResult(result: { readonly outcome: string; readonly reason?: RemoteEnrichmentFailure; readonly issues?: readonly string[] }): InspectionKey {
  if (result.outcome === 'partial') return 'partial';
  if (result.outcome === 'cutoff') return 'cutoff';
  if (result.reason === 'policy-blocked' && result.issues?.includes('identity-conflict')) return 'identity-unresolved';
  return result.reason ? inspectionKeyForFailure(result.reason) : 'inspection-failed';
}

type BindingRuntimeSample = { readonly status: BindingHealthState; readonly reason?: string; readonly state: string };

function bindingRuntimeRow(sample: { readonly status: BindingHealthState }): WirePresentationRow {
  return wireStates[wirePresentationKey(false, sample.status)];
}

export function bindingRuntimeDetail(sample: BindingRuntimeSample): string {
  const reason = sample.reason?.trim();
  const state = `${bindingRuntimeCopy.reported}: ${sample.state}.`;
  const row = bindingRuntimeRow(sample);
  if (row.faultMarker) return `${row.label}: ${reason || sample.state}. ${state}`;
  return `${state}${reason ? ` Reason: ${reason}.` : ''}`;
}

export function bindingRuntimeFault(sample: { readonly status: BindingHealthState }): boolean {
  return bindingRuntimeRow(sample).faultMarker;
}

export function bindingRuntimeListFault(sample: BindingRuntimeSample | undefined, kind?: WireKind) {
  if (!sample) return;
  const { label, colour, faultMarker } = bindingRuntimeRow(sample);
  if (!faultMarker) return;
  const reason = sample.reason || sample.state;
  return {
    ink: wireColourRole(colour, kind), glyph: '⚠',
    marker: `${label}: ${reason || 'runtime reported a fault'}`,
    button: `Runtime ${label.charAt(0).toLowerCase()}${label.slice(1)}: ${reason || 'reported fault'}`
  };
}

export function bindingRuntimeSummary(sample: BindingRuntimeSample, age: string): string {
  return `${bindingRuntimeDetail(sample)} ${bindingRuntimeCopy.sampleChecked} ${age}. ${bindingRuntimeCopy.caveat}`;
}

function bindingRuntimeAriaSummary(sample: BindingRuntimeSample, age: string): string {
  return `${bindingRuntimeDetail(sample)} ${bindingRuntimeCopy.sampleChecked} ${age}.`;
}

export function bindingRuntimePresentation(historical: boolean, checksEnabled: boolean, kind: WireKind | undefined,
  report?: { readonly sample: BindingRuntimeSample; readonly age: string }) {
  if (!historical && report) {
    const { sample, age } = report;
    const row = bindingRuntimeRow(sample);
    return { state: sample.status, text: bindingRuntimeSummary(sample, age), aria: bindingRuntimeAriaSummary(sample, age),
      ink: row.faultMarker ? wireColourRole(row.colour, kind) : undefined };
  }
  const key = wirePresentationKey(historical, undefined);
  const { label, explanation } = wireStates[key];
  if (!historical && !checksEnabled) return { state: 'disabled', text: `${bindingRuntimeCopy.disabled} ${explanation}` };
  return { state: key, text: `${label}. ${explanation}` };
}

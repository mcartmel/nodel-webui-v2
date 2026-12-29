import type { FixtureEdge, FixtureNode, FixturePort, PortSide } from './fixture';
import { MAX_PHYSICAL_PORT_ROWS, type CustomFootprintRequest, type FootprintMode, type OverflowDirection, type TakeoffRole } from './card-footprint';
import { glyph, iconButton, type CanvasIcon } from './canvas-controls';
import { presenceLabels, type TopologyDiagnostics, type WiringSample } from './topology-diagnostics';
import { addressReasonLabel, addressStateLabel, bindingRuntimeFault, bindingRuntimeListFault, bindingRuntimePresentation, type WireInkPalette } from './topology-presentation';
// The chooser is loaded only by the isolated Konva experiment, so keep this
// disclosure registration out of the normal application entry bundle.
import '../../components/nodel-collapse';

export const BINDINGS_PER_PAGE = 8;
const LAST_KNOWN = 'Last-known, unconfirmed';
const EVIDENCE_SUFFIX = ` · ${LAST_KNOWN}`;

export interface BindingChoice {
  id: string;
  identity: string;
  /** Human-facing kind; synthetic edges deliberately remain untyped. */
  kind?: 'action' | 'event';
  from: BindingChoiceEndpoint;
  to: BindingChoiceEndpoint;
  accessibleName: string;
  historical?: boolean;
  alias?: string;
  ownerId?: string;
  ownerName?: string;
}
export interface BindingChoiceEndpoint {
  nodeId?: string;
  available?: boolean;
  nodeName: string;
  endpointName: string;
  locality?: 'local' | 'remote';
  owner: boolean;
}
type OverflowScope = { side?: PortSide; direction?: OverflowDirection; role?: TakeoffRole };
export interface ChooserContext extends OverflowScope {
  nodeId: string;
  overlap?: ReadonlyMap<string, string>;
  binding?: Pick<BindingChoice, 'id' | 'identity'>;
}
/** Renderer callback contract for the shared inspector/grip resize command. */
export type FootprintResizeRequest = { readonly mode: Exclude<FootprintMode, 'custom'> } | CustomFootprintRequest;

/** Evidence and route ink may change without changing the binding's identity. */
export function bindingIdentity(edge: FixtureEdge): string {
  return JSON.stringify([edge.from.nodeId, edge.from.portId, edge.to.nodeId, edge.to.portId,
    edge.ownerId, edge.bindingKind, edge.bindingAlias]);
}

export function currentBinding(edges: ReadonlyMap<string, FixtureEdge>, id: string, identity: string): FixtureEdge | undefined {
  const edge = edges.get(id);
  return edge && bindingIdentity(edge) === identity ? edge : undefined;
}

export function bindingEndpointMatches(card: FixtureNode, endpoint: FixtureEdge['from'], scope: OverflowScope): boolean {
  if (endpoint.nodeId !== card.id) return false;
  if (!scope.side) return true;
  const attachment = card.footprint?.attachment(endpoint.portId);
  return attachment?.side === scope.side && 'role' in attachment &&
    (!scope.direction || scope.direction === attachment.direction) && (!scope.role || scope.role === attachment.role);
}

/** One row per native wire, never per takeoff. Event owner can be the destination. */
export function bindingChoices(
  card: FixtureNode | undefined, edges: Iterable<FixtureEdge>, nodes: ReadonlyMap<string, FixtureNode>, filter?: PortSide | OverflowScope
): BindingChoice[] {
  const choices: BindingChoice[] = [];
  const scope = typeof filter === 'string' ? { side: filter } : filter ?? {};
  const portMaps = new Map<string, ReadonlyMap<string, FixturePort>>();
  const port = ({ nodeId, portId }: FixtureEdge['from']) => {
    let ports = portMaps.get(nodeId);
    if (!ports) {
      ports = new Map(nodes.get(nodeId)?.ports.map(item => [item.id, item]));
      portMaps.set(nodeId, ports);
    }
    return ports.get(portId);
  };
  for (const edge of edges) {
    if (card && !bindingEndpointMatches(card, edge.from, scope) && !bindingEndpointMatches(card, edge.to, scope)) continue;
    const start = port(edge.from);
    const end = port(edge.to);
    const endpoint = (reference: FixtureEdge['from'], item: FixturePort | undefined): BindingChoiceEndpoint => {
      const node = nodes.get(reference.nodeId);
      const locality = item?.localKind?.startsWith('remote-') ? 'remote'
        : item?.localKind?.startsWith('local-') ? 'local' : undefined;
      // The alias is meaningful on the remote side only. Keep ordinary port
      // names intact and never infer an owner for synthetic/untyped edges.
      const endpointName = locality === 'remote' && edge.bindingAlias !== undefined
        ? edge.bindingAlias : item?.label ?? reference.portId;
      return {
        nodeId: reference.nodeId,
        available: node !== undefined,
        nodeName: node?.name ?? reference.nodeId,
        endpointName,
        ...(locality ? { locality } : {}),
        owner: Boolean(locality === 'remote' && edge.ownerId && reference.nodeId === edge.ownerId)
      };
    };
    const source = endpoint(edge.from, start);
    const destination = endpoint(edge.to, end);
    const kindName = edge.bindingKind === 'action' ? 'Action call' : edge.bindingKind === 'event' ? 'Event delivery' : 'Binding';
    const endpointName = (value: BindingChoiceEndpoint) => `${value.nodeName}, ${value.endpointName}${value.owner ? ', Owner' : ''}`;
    choices.push({
      id: edge.id,
      identity: bindingIdentity(edge),
      ...(edge.bindingKind ? { kind: edge.bindingKind } : {}),
      from: source,
      to: destination,
      ...(edge.historical ? { historical: true } : {}),
      ...(edge.bindingAlias === undefined ? {} : { alias: edge.bindingAlias }),
      ownerId: edge.ownerId ?? edge.from.nodeId,
      ...(edge.ownerId === undefined ? {} : { ownerName: nodes.get(edge.ownerId)?.name ?? edge.ownerId }),
      accessibleName: `${kindName}: ${endpointName(source)} to ${endpointName(destination)}${edge.historical ? EVIDENCE_SUFFIX : ''}`
    });
  }
  // Evidence promotion must not move a row, even for identical display names.
  const sortName = (choice: BindingChoice) => choice.historical ? choice.accessibleName.slice(0, -EVIDENCE_SUFFIX.length) : choice.accessibleName;
  return choices.sort((a, b) => {
    const left = sortName(a), right = sortName(b);
    return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

interface ChooserModel {
  name: string;
  iconHost?: string;
  hostDescription?: string;
  choices: readonly BindingChoice[];
  overflowPorts?: number;
  overflowBySide: Readonly<Record<PortSide, number>>;
  overflowDirections?: Readonly<Record<OverflowDirection, number>>;
  overflowRoles?: Readonly<Record<TakeoffRole, number>>;
  canExpand: boolean;
  canCompact: boolean;
  footprintMode?: FootprintMode;
  footprintRows?: number;
  fittedRows?: number;
  footprintConstraint?: string;
  savedMap?: { canRemove: boolean; detail: string; label?: string; lastSeenAt?: number; scope?: string };
}

type BindingRef = NonNullable<ChooserContext['binding']>;
type BindingEnd = 'from' | 'to';
type Camera = { x: number; y: number; scale: number };
type KindFilter = '' | NonNullable<BindingChoice['kind']>;
type Auxiliary = 'filter' | 'menu' | 'size' | undefined;

export interface ChooserActions {
  read(context: ChooserContext, temporary: boolean): ChooserModel | undefined;
  select(context: ChooserContext, choice: BindingChoice, temporary: boolean): boolean;
  isTraced(binding: BindingRef): boolean;
  connection?(choice: BindingChoice): { detail: string; source?: () => void; destination?: () => void; toggle?: { label: string; active: boolean; run: () => void } } | undefined;
  navigate?(choice: BindingChoice, end: BindingEnd): boolean;
  /** Current, already-validated node UI/search destination. */
  nodeDestination?(nodeId: string): { href: string; fallback: boolean } | undefined;
  loadHostImage?(host: string): Promise<HTMLImageElement>;
  camera?(): Camera | undefined;
  restoreCamera?(saved: Camera, subjectEnd?: BindingEnd): void;
  closeExact?(binding: BindingRef): void;
  /** A history fallback can clear the canvas trace without closing the list. */
  inspectionChanged?(context: ChooserContext | undefined, userAction: boolean, clearTrace?: boolean): void;
  bindingUnavailable?(binding: BindingRef): string;
  /** Advisory, session-only runtime evidence; missing coverage is not a fault. */
  diagnostics?(): TopologyDiagnostics | undefined;
  diagnosticKey?(nodeId: string): string | undefined;
  sample?(choice: BindingChoice): WiringSample | undefined;
  /** Explicit session policy; absence of samples alone does not imply disabled checks. */
  healthChecksEnabled?(): boolean;
  /** All validated overlap choices, not just the rendered page; undefined releases the preview. */
  previewOverlap?(choices: readonly BindingChoice[] | undefined): void;
  resize(context: ChooserContext, mode: 'auto' | 'expand' | 'compact'): string;
  /** Implemented by renderers adopting strict Custom row sizing. */
  resizeFootprint?(context: ChooserContext, request: FootprintResizeRequest): string;
  restoreFocus(previous: HTMLElement | undefined): void;
  /** Renderer owns confirmation. */
  forget?(context: ChooserContext): void;
}

interface InspectorView {
  context: ChooserContext;
  page: number;
  scroll: { body: number; panel: number };
  selected: BindingRef | undefined;
  focus: BindingRef | HTMLElement | undefined;
  filter: string;
  kind: KindFilter;
  auxiliary: Auxiliary;
  feedback: string;
  subjectEnd: BindingEnd | undefined;
}

interface BindingRow {
  binding: BindingRef;
  item: HTMLLIElement;
  button: HTMLButtonElement;
  title: HTMLElement;
  peer: HTMLElement;
  evidence: HTMLElement;
  fault: HTMLElement;
}

interface FollowStep {
  view: InspectorView;
  origin: InspectorView | undefined;
  name: string;
  camera: Camera | undefined;
  overflowOrder: readonly BindingRef[] | undefined;
}

const FOLLOW_HISTORY_LIMIT = 12;
const ref = ({ id, identity }: BindingRef): BindingRef => ({ id, identity });
const otherEnd = (end: BindingEnd): BindingEnd => end === 'from' ? 'to' : 'from';

function sameBinding(a: BindingRef, b?: BindingRef): boolean {
  return a.id === b?.id && a.identity === b.identity;
}

function sameContext(a: ChooserContext, b?: ChooserContext): boolean {
  return a.nodeId === b?.nodeId && a.side === b.side && a.direction === b.direction && a.role === b.role &&
    (a.binding ? sameBinding(a.binding, b.binding) : !b.binding) && a.overlap === b.overlap;
}

function text(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

function part<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, label?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  if (label !== undefined) element.textContent = label;
  return element;
}

/** One nonmodal surface. A temporary chooser never rewrites the inspector's view. */
export class BindingChooser {
  private readonly panel = part('section', 'canvas-binding-chooser nodel-panel');
  private readonly heading = part('h2', 'canvas-binding-heading');
  private readonly nodeName = part('p', 'canvas-binding-node-name');
  private readonly hostImage = part('img', 'canvas-binding-host-image');
  private readonly hostDetail = part('p', 'canvas-binding-host-detail');
  private readonly nodeNavigation = this.navigationAnchor();
  private readonly status = part('p', 'canvas-binding-count');
  private readonly body = part('div', 'canvas-binding-body');
  private readonly list = part('ul', 'canvas-binding-list nodel-list');
  private readonly empty = part('p', 'canvas-binding-empty');
  private readonly detail = part('div', 'canvas-binding-detail');
  private readonly detailTitle = part('h3', 'canvas-binding-alias');
  private readonly detailKind = part('p', 'canvas-binding-kind');
  private readonly fromName = part('div', 'canvas-binding-names');
  private readonly toName = part('div', 'canvas-binding-names');
  private readonly fromNodeName = part('span', 'canvas-binding-endpoint-node-name');
  private readonly toNodeName = part('span', 'canvas-binding-endpoint-node-name');
  private readonly fromNavigation = this.navigationAnchor();
  private readonly toNavigation = this.navigationAnchor();
  private readonly fromEndpointName = part('span', 'canvas-binding-endpoint-description');
  private readonly toEndpointName = part('span', 'canvas-binding-endpoint-description');
  private readonly fromCard: HTMLElement;
  private readonly toCard: HTMLElement;
  private readonly evidence = part('p', 'canvas-binding-evidence');
  private readonly wiringStatus = part('p', 'canvas-binding-wiring-status');
  private readonly recheckBinding = this.button('Recheck binding', () => this.refreshExactBinding());
  private readonly connectionDetail = part('p', 'canvas-binding-connection');
  private readonly source = this.button('Go to source', () => this.locate('from'), 'locate');
  private readonly destination = this.button('Go to destination', () => this.locate('to'), 'locate');
  private readonly follow = this.button('', () => this.followPeer());
  private readonly unavailable = part('p', 'canvas-binding-unavailable');
  private readonly toggle = this.button('', () => this.connection?.toggle?.run());
  private connection: ReturnType<NonNullable<ChooserActions['connection']>>;
  private readonly back = this.button('Bindings', () => this.backToList(), 'back', true);
  private readonly backNode = this.button('', () => { if (!this.backFollow(true)) this.refresh(); });
  private readonly backNodeLabel = document.createElement('span');
  private readonly filterButton = this.button('Filter', () => this.toggleAuxiliary('filter'), 'filter');
  private readonly filters = part('div', 'canvas-binding-filters nodel-popover');
  private readonly search = part('input', 'nodel-field');
  private readonly kindFilter = part('select', 'nodel-field');
  private readonly scopes = part('div', 'canvas-binding-scopes');
  private readonly all = this.button('All bindings', () => this.scope());
  private readonly left = this.button('Left overflow', () => this.scope('left'));
  private readonly right = this.button('Right overflow', () => this.scope('right'));
  private readonly above = this.button('Above window', () => this.scope(this.context?.side, 'above'));
  private readonly below = this.button('Below window', () => this.scope(this.context?.side, 'below'));
  private readonly aliases = this.button('Remote aliases', () => this.scope(this.context?.side, this.context?.direction, 'alias'));
  private readonly locals = this.button('Local endpoints', () => this.scope(this.context?.side, this.context?.direction, 'local'));
  private readonly pagination = part('footer', 'canvas-binding-pagination');
  private readonly detailsNavigation = part('footer', 'canvas-binding-pagination canvas-binding-detail-nav');
  private readonly pageText = document.createElement('p');
  private readonly feedback = part('p', 'canvas-binding-feedback');
  private readonly constraint = part('p', 'canvas-binding-constraint');
  private readonly previous = this.button('Previous page', () => this.turn(-1), 'previous');
  private readonly next = this.button('Next page', () => this.turn(1), 'next');
  private readonly previousBinding = this.button('Previous binding', () => this.stepBinding(-1), 'previous', true, 'Previous');
  private readonly nextBinding = this.button('Next binding', () => this.stepBinding(1), 'next', true, 'Next');
  private readonly menu = this.button('Node menu', () => this.toggleAuxiliary('menu'), 'more');
  private readonly nodeMenu = part('div', 'canvas-binding-node-menu nodel-popover');
  private readonly refreshBindings = this.button('Refresh bindings', () => this.refreshOwnerBindings());
  private readonly diagnosticsStatus = part('p', 'canvas-binding-diagnostics-status');
  private readonly diagnosticsLabel = part('span', 'canvas-binding-diagnostics-label');
  private readonly diagnosticsTime = document.createElement('time');
  private readonly diagnosticsCoverage = part('span', 'canvas-binding-diagnostics-coverage');
  private readonly diagnosticsDetails = document.createElement('nodel-collapse');
  private readonly diagnosticsDetailContent = part('div', 'canvas-binding-diagnostics-detail');
  private readonly addressDisclosure = document.createElement('nodel-collapse');
  private readonly addressContent = part('div', 'canvas-binding-address-content');
  private readonly sizeButton = this.button('Card size', () => this.toggleAuxiliary('size'), 'size', true);
  private readonly sizing = part('div', 'canvas-binding-sizing');
  private readonly expand = this.button('Fit all ports', () => this.resize('expand'), undefined, true, 'Fit all');
  private readonly compact = this.button('Compact', () => this.resize('compact'));
  private readonly automatic = this.button('Auto', () => this.resize('auto'));
  private readonly custom = this.button('Custom', () => this.applyCustom());
  private readonly customRows = part('input', 'nodel-field');
  private readonly customRowsLabel = document.createElement('label');
  private readonly customMinus = this.button('Decrease physical port rows', () => this.stepCustom(-1), 'minus');
  private readonly customPlus = this.button('Increase physical port rows', () => this.stepCustom(1), 'plus');
  private readonly dismissButton = this.button('Close', () => this.restoreInspection(true), 'close');
  private readonly savedSection = part('section', 'canvas-binding-saved-section');
  private readonly savedDetail = document.createElement('p');
  private readonly remove = this.button('Remove from saved map', () => { if (this.context) this.actions.forget?.(this.context); });
  private page = 0;
  private pageCount = 0;
  private context: ChooserContext | undefined;
  private ageTimer: ReturnType<typeof setInterval> | undefined;
  private ageSuspended = false;
  private rendered: readonly BindingChoice[] = [];
  private rows = new Map<string, BindingRow>();
  private rowView = '';
  private selected: BindingRef | undefined;
  private temporary = false;
  private suspended: InspectorView | undefined;
  private listOrigin: InspectorView | undefined;
  private returnFocus: HTMLElement | undefined;
  private selecting = false;
  private filter = '';
  private kind: KindFilter = '';
  private auxiliary: Auxiliary;
  private subjectEnd: BindingEnd | undefined;
  // Revealing a single port can take an entire fan-out out of overflow. Keep
  // the exact ordered references, not stale choices, while browsing details.
  private overflowOrder: readonly BindingRef[] | undefined;
  private readonly history: FollowStep[] = [];
  private hostImageToken = 0;

  constructor(host: HTMLElement, private readonly actions: ChooserActions) {
    this.nodeName.tabIndex = 0;
    this.panel.hidden = true;
    this.panel.id = 'topology-binding-chooser';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-labelledby', 'topology-binding-heading topology-binding-node-name');
    this.panel.setAttribute('aria-describedby', 'topology-binding-count');
    const header = part('header', 'canvas-binding-header');
    this.heading.id = 'topology-binding-heading';
    this.heading.tabIndex = -1;
    const tools = part('div', 'canvas-binding-tools');
    tools.append(this.filterButton, this.menu, this.dismissButton);
    const headings = part('div', 'canvas-binding-headings');
    this.nodeName.id = 'topology-binding-node-name';
    this.nodeName.tabIndex = 0;
    this.hostImage.alt = '';
    this.hostImage.setAttribute('aria-hidden', 'true');
    this.hostImage.hidden = true;
    this.hostDetail.hidden = true;
    this.status.id = 'topology-binding-count';
    headings.append(this.heading, this.hostImage, this.nodeName, this.nodeNavigation, this.hostDetail, this.status);
    const breadcrumbs = part('nav', 'canvas-binding-breadcrumbs');
    breadcrumbs.setAttribute('aria-label', 'Inspection history');
    this.backNode.append(glyph('back'), this.backNodeLabel);
    breadcrumbs.append(this.back, this.backNode);
    header.append(headings, tools, breadcrumbs);

    this.filters.id = 'topology-binding-filters';
    this.filterButton.setAttribute('aria-controls', this.filters.id);
    this.search.type = 'search';
    this.search.placeholder = 'Filter bindings';
    this.search.setAttribute('aria-label', 'Filter bindings');
    this.search.addEventListener('input', () => { this.filter = this.search.value; this.filterChanged(); });
    this.kindFilter.setAttribute('aria-label', 'Binding type');
    this.kindFilter.add(new Option('All types', ''));
    this.kindFilter.add(new Option('Actions', 'action'));
    this.kindFilter.add(new Option('Events', 'event'));
    this.kindFilter.addEventListener('change', () => { this.kind = this.kindFilter.value as KindFilter; this.filterChanged(); });
    const filterFields = part('div', 'canvas-binding-filter-fields');
    filterFields.append(this.search, this.kindFilter);
    this.scopes.setAttribute('role', 'group');
    this.scopes.setAttribute('aria-label', 'Binding scope');
    this.scopes.append(this.all, this.left, this.right, this.above, this.below, this.aliases, this.locals);
    this.filters.append(filterFields, this.scopes);

    this.nodeMenu.id = 'topology-binding-node-menu';
    this.menu.setAttribute('aria-controls', this.nodeMenu.id);
    this.sizeButton.classList.add('nodel-menu-item');
    this.remove.classList.add('nodel-menu-item');
    this.sizing.id = 'topology-binding-sizing';
    this.sizeButton.setAttribute('aria-controls', this.sizing.id);
    this.customRows.type = 'number';
    this.customRows.min = '0';
    this.customRows.max = String(MAX_PHYSICAL_PORT_ROWS);
    this.customRows.step = '1';
    this.customRows.inputMode = 'numeric';
    this.customRows.setAttribute('aria-label', 'Custom physical port rows');
    this.customRowsLabel.textContent = 'Rows';
    this.customRowsLabel.append(this.customRows);
    this.customRows.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyCustom(); }
    });
    const modes = part('div', 'canvas-binding-modes');
    modes.append(this.automatic, this.expand, this.compact, this.custom);
    const stepper = part('div', 'canvas-binding-stepper');
    stepper.append(this.customMinus, this.customRowsLabel, this.customPlus);
    this.constraint.setAttribute('aria-live', 'polite');
    this.sizing.append(modes, stepper, this.constraint);
    this.refreshBindings.classList.add('nodel-menu-item');
    this.diagnosticsStatus.setAttribute('aria-live', 'polite');
    this.diagnosticsStatus.append(this.diagnosticsLabel, this.diagnosticsTime, this.diagnosticsCoverage);
    this.diagnosticsDetails.className = 'canvas-binding-details';
    this.diagnosticsDetails.setAttribute('label', 'Details');
    this.diagnosticsDetails.append(this.diagnosticsDetailContent);
    this.addressDisclosure.className = 'canvas-binding-address';
    this.addressDisclosure.setAttribute('label', 'Address diagnostics');
    this.addressDisclosure.hidden = true;
    this.addressDisclosure.append(this.addressContent);
    this.savedSection.append(this.savedDetail, this.remove);
    this.nodeMenu.append(this.refreshBindings, this.sizeButton, this.sizing, this.diagnosticsStatus,
      this.diagnosticsDetails, this.addressDisclosure, this.savedSection);

    this.list.setAttribute('role', 'list'); // Preserve list semantics under list-style:none (WebKit).
    this.pageText.id = 'topology-binding-page';
    this.pageText.setAttribute('aria-live', 'polite');
    this.pagination.append(this.previous, this.pageText, this.next);
    this.detailsNavigation.append(this.previousBinding, this.nextBinding);
    this.feedback.setAttribute('role', 'status');
    this.detailTitle.setAttribute('aria-live', 'polite');
    this.unavailable.id = 'topology-binding-unavailable';
    this.fromCard = this.endpointCard('From', this.fromName, this.source);
    this.toCard = this.endpointCard('To', this.toName, this.destination);
    this.fromName.append(this.fromNodeName, this.fromNavigation, this.fromEndpointName);
    this.toName.append(this.toNodeName, this.toNavigation, this.toEndpointName);
    this.wiringStatus.setAttribute('role', 'status');
    this.detail.append(this.detailKind, this.detailTitle, this.fromCard,
      this.toCard, this.unavailable, this.evidence, this.wiringStatus, this.recheckBinding, this.connectionDetail, this.toggle);
    this.body.append(this.filters, this.nodeMenu, this.feedback, this.empty, this.list, this.detail);
    this.panel.append(header, this.body, this.pagination, this.detailsNavigation);
    this.panel.addEventListener('keydown', this.keyDown);
    this.panel.addEventListener('focusout', this.focusOut);
    document.addEventListener('pointerdown', this.outsidePointer);
    host.append(this.panel);
  }

  private button(label: string, activate: () => void, icon?: CanvasIcon, showLabel = !icon, visibleLabel = label): HTMLButtonElement {
    const button = part('button', 'nodel-button nodel-button-ghost');
    button.type = 'button';
    if (icon) iconButton(button, icon, label, label);
    else if (label) button.setAttribute('aria-label', label);
    if (showLabel && visibleLabel) button.append(document.createTextNode(visibleLabel));
    button.addEventListener('click', activate);
    return button;
  }

  private navigationAnchor(): HTMLAnchorElement {
    const anchor = part('a', 'canvas-binding-navigation');
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.addEventListener('pointerdown', () => this.captureNavigationPress(anchor));
    anchor.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.repeat) this.captureNavigationPress(anchor);
    });
    const validateActivation = (event: MouseEvent) => {
      const held = anchor.dataset.heldNavigation;
      delete anchor.dataset.heldNavigation;
      const activation = held ?? JSON.stringify([this.navigationContext(), anchor.dataset.nodeId, anchor.href]);
      if (!this.navigationStillCurrent(anchor, activation)) event.preventDefault();
    };
    anchor.addEventListener('click', validateActivation);
    // Middle-button activation dispatches auxclick rather than click. Apply
    // the same press-time evidence check before the browser opens its tab.
    anchor.addEventListener('auxclick', validateActivation);
    return anchor;
  }

  private navigationContext(): string {
    const context = this.context;
    return JSON.stringify([context?.nodeId, context?.binding?.id, context?.binding?.identity, this.temporary]);
  }

  private captureNavigationPress(anchor: HTMLAnchorElement): void {
    anchor.dataset.heldNavigation = JSON.stringify([this.navigationContext(), anchor.dataset.nodeId, anchor.href]);
  }

  private navigationStillCurrent(anchor: HTMLAnchorElement, held: string): boolean {
    try {
      const [context, nodeId, href] = JSON.parse(held) as [string, string, string];
      if (!anchor.hasAttribute('href') || this.context?.binding && !this.readExact(this.context)) return false;
      const destination = nodeId ? this.actions.nodeDestination?.(nodeId) : undefined;
      const currentHref = destination?.href ? new URL(destination.href, anchor.ownerDocument.baseURI).href : undefined;
      return context === this.navigationContext() && nodeId === anchor.dataset.nodeId &&
        href === anchor.href && href === currentHref;
    } catch { return false; }
  }

  private setNavigation(anchor: HTMLAnchorElement, nodeId: string | undefined, name: string, detailIdentity?: string): void {
    const destination = nodeId ? this.actions.nodeDestination?.(nodeId) : undefined;
    if (!nodeId || !destination?.href || !name) {
      anchor.hidden = true;
      anchor.removeAttribute('href');
      anchor.removeAttribute('aria-label');
      anchor.removeAttribute('title');
      anchor.removeAttribute('data-hint');
      delete anchor.dataset.nodeId;
      delete anchor.dataset.identity;
      return;
    }
    const label = destination.fallback ? `Find ${name} in Network` : `Open ${name} in new tab`;
    const icon = destination.fallback ? 'search' : 'external';
    anchor.hidden = false;
    anchor.href = destination.href;
    anchor.setAttribute('aria-label', label);
    anchor.title = label;
    anchor.dataset.hint = label;
    anchor.dataset.nodeId = nodeId;
    if (detailIdentity) anchor.dataset.identity = detailIdentity;
    else delete anchor.dataset.identity;
    anchor.replaceChildren(glyph(icon));
  }

  /** Refresh only the navigation anchors from current evidence, without rerendering inspector state. */
  refreshNavigation(): void {
    const context = this.context;
    if (!context || this.panel.hidden) {
      this.setNavigation(this.nodeNavigation, undefined, '');
      this.setNavigation(this.fromNavigation, undefined, '');
      this.setNavigation(this.toNavigation, undefined, '');
      return;
    }
    const model = this.actions.read(context, this.temporary);
    this.setNavigation(this.nodeNavigation, context.overlap ? undefined : context.nodeId, model?.name ?? this.nodeName.textContent ?? '');
    const choice = context.binding ? this.readExact(context) : undefined;
    if (!choice) {
      this.setNavigation(this.fromNavigation, undefined, '');
      this.setNavigation(this.toNavigation, undefined, '');
      return;
    }
    const self = choice.from.nodeId !== undefined && choice.from.nodeId === choice.to.nodeId;
    for (const [end, anchor] of [['from', this.fromNavigation], ['to', this.toNavigation]] as const) {
      const endpoint = choice[end];
      // A self-link has one node destination, not two adjacent duplicate anchors.
      this.setNavigation(anchor, self && end === 'to' ? undefined : endpoint.nodeId, endpoint.nodeName, choice.identity);
    }
  }

  private endpointCard(label: string, names: HTMLElement, button: HTMLButtonElement): HTMLElement {
    const card = part('div', 'canvas-binding-endpoint');
    card.append(part('span', 'canvas-binding-endpoint-label', label), names, button);
    return card;
  }

  get open(): boolean { return this.context !== undefined; }
  get inspecting(): boolean { return this.open && !this.temporary || this.suspended !== undefined; }

  inspect(context: ChooserContext, focus = false): void {
    const opener = this.opener(focus);
    if (this.temporary) this.restoreInspection(false);
    const current = this.context;
    if (sameContext(context, current)) this.refresh();
    else {
      const origin = context.binding && current && !current.binding && current.nodeId === context.nodeId ? this.snapshot() : undefined;
      this.history.length = 0;
      this.overflowOrder = undefined;
      if (current?.binding) this.actions.closeExact?.(current.binding);
      this.listOrigin = origin ? { ...origin, focus: origin.focus ?? context.binding }
        : context.binding ? this.defaultOrigin(context) : undefined;
      this.show(context);
    }
    if (this.context) this.actions.inspectionChanged?.(this.context, true);
    if (focus && this.open) {
      if (opener) this.returnFocus = opener;
      this.heading.focus({ preventScroll: true });
    }
  }

  choose(context: ChooserContext, focus = false): void {
    const opener = this.opener(focus);
    if (!this.temporary) {
      this.suspended = this.context ? this.snapshot() : undefined;
      if (!this.suspended && opener) this.returnFocus = opener;
    }
    if (this.context?.overlap && !context.overlap) this.actions.previewOverlap?.(undefined);
    this.temporary = true;
    this.show(context);
    if (focus && this.open) this.heading.focus({ preventScroll: true });
  }

  private opener(focus: boolean): HTMLElement | undefined {
    const active = document.activeElement;
    return focus && active instanceof HTMLElement && active !== document.body && !this.panel.contains(active) ? active : undefined;
  }

  private show(context: ChooserContext): void {
    this.useView(this.defaultView(context));
    this.render(false);
  }

  private defaultView(context: ChooserContext): InspectorView {
    return { context, page: 0, scroll: { body: 0, panel: 0 }, selected: undefined, focus: undefined,
      filter: '', kind: '', auxiliary: undefined, feedback: '', subjectEnd: undefined };
  }

  private defaultOrigin(context: ChooserContext): InspectorView {
    const { binding, overlap: _overlap, ...list } = context;
    return { ...this.defaultView(list), selected: binding, focus: binding };
  }

  private snapshot(): InspectorView {
    const active = document.activeElement;
    const row = this.rendered.find(item => item.id === (active as HTMLElement | null)?.dataset.bindingId);
    return { context: this.context!, page: this.page, scroll: { body: this.body.scrollTop, panel: this.panel.scrollTop }, selected: this.selected,
      focus: row ? ref(row) : active instanceof HTMLElement && this.panel.contains(active) ? active : undefined,
      filter: this.filter, kind: this.kind, auxiliary: this.auxiliary, feedback: this.feedback.textContent ?? '', subjectEnd: this.subjectEnd };
  }

  private useView(view: InspectorView): void {
    this.context = view.context;
    this.page = view.page;
    this.selected = view.selected;
    this.filter = view.filter;
    this.kind = view.kind;
    this.auxiliary = view.auxiliary;
    this.subjectEnd = view.subjectEnd;
    if (this.search.value !== this.filter) this.search.value = this.filter;
    if (this.kindFilter.value !== this.kind) this.kindFilter.value = this.kind;
    text(this.feedback, view.feedback);
    this.body.scrollTop = 0;
    this.panel.scrollTop = 0;
  }

  refreshIf(affected: (context: ChooserContext) => boolean): void {
    if (this.context && affected(this.context)) this.refresh();
  }

  reportBindingChange(message: string): void {
    if (this.context && !this.temporary) text(this.feedback, message);
  }

  clearBindingHighlight(): void {
    if (this.selected && !this.context?.binding) { this.selected = undefined; this.refresh(); }
    if (this.suspended && !this.suspended.context.binding) this.suspended.selected = undefined;
  }

  refresh(preserveFocusedBinding = true): void {
    if (!this.selecting) this.render(preserveFocusedBinding);
  }

  setWireInk(palette: WireInkPalette): void {
    for (const [role, ink] of Object.entries(palette)) this.panel.style.setProperty(`--canvas-binding-ink-${role}`, ink);
  }

  setSuspended(suspended: boolean): void {
    if (this.ageSuspended === suspended) return;
    this.ageSuspended = suspended;
    if (suspended) this.stopAgeTimer();
    else this.refresh(); // Recompute the visible sample age before restarting the interval.
  }

  private clearHostImage(): void {
    this.hostImageToken += 1;
    this.hostImage.hidden = true;
    this.hostImage.title = '';
    delete this.hostImage.dataset.host;
    this.hostImage.removeAttribute('src');
  }

  private syncHost(model?: ChooserModel): void {
    const subject = this.context?.overlap ? undefined : model;
    const host = subject?.iconHost;
    const detail = [subject?.hostDescription, host ? `Host: ${host}.` : ''].filter(Boolean).join(' ');
    this.hostDetail.hidden = !detail;
    text(this.hostDetail, detail);
    this.hostDetail.setAttribute('aria-label', detail);
    this.hostDetail.title = detail;
    if (this.hostImage.dataset.host === host) return;
    this.clearHostImage();
    if (!host || !this.actions.loadHostImage) return;
    this.hostImage.dataset.host = host;
    const token = this.hostImageToken;
    void this.actions.loadHostImage(host).then(image => {
      if (!this.context || this.context.overlap || token !== this.hostImageToken || this.hostImage.dataset.host !== host) return;
      this.hostImage.src = image.src;
      this.hostImage.title = `Host ${host}`;
      this.hostImage.hidden = false;
    }).catch(() => {
      // Remove the failed-key marker so a later inspector refresh can retry.
      if (token !== this.hostImageToken || this.hostImage.dataset.host !== host) return;
      this.clearHostImage();
    });
  }

  private render(preserveFocusedBinding: boolean, restore?: InspectorView): void {
    if (!this.context) return;
    const active = document.activeElement as HTMLElement | null;
    const hadFocus = this.panel.contains(active);
    let model = this.actions.read(this.context, this.temporary);
    const missing = this.context.binding;
    let exact = missing && model?.choices.find(choice => sameBinding(choice, missing));
    if (missing && !exact && !this.temporary) {
      // Evidence can change, but a reused ID is never the same assignment.
      const list = this.listOrigin ?? this.defaultOrigin(this.context);
      const subject = this.actions.read({ nodeId: this.context.nodeId }, false);
      exact = this.unavailablePeerChoice(subject, missing);
      model = exact || sameContext(list.context, { nodeId: this.context.nodeId }) ? subject : this.actions.read(list.context, false);
      if (!exact && model) {
        restore = { ...list, selected: undefined, feedback: this.unavailableMessage(missing) };
        this.listOrigin = undefined;
        this.overflowOrder = undefined;
        this.useView(restore);
        this.publish(false);
        if (this.context !== restore.context || this.temporary) return;
      }
    }
    if (!model || this.context.overlap && !model.choices.length) {
      if (this.temporary || !this.backFollow(false)) this.restoreInspection(hadFocus);
      return;
    }
    this.panel.hidden = false;
    const view = this.temporary ? 'choose' : exact ? 'detail' : 'list';
    this.panel.dataset.view = view;
    if (this.context.overlap) this.actions.previewOverlap?.(model.choices);
    text(this.heading, view === 'choose' ? 'Choose binding' : view === 'detail' ? 'Binding details' : 'Bindings');
    text(this.nodeName, this.context.overlap ? '' : model.name);
    this.nodeName.setAttribute('aria-label', this.context.overlap ? '' : model.name);
    this.nodeName.title = this.context.overlap ? '' : model.name;
    this.nodeName.hidden = !!this.context.overlap;
    this.syncHost(model);
    this.back.hidden = !exact;
    const prior = this.history.at(-1);
    this.backNode.hidden = !prior || this.temporary;
    text(this.backNodeLabel, prior ? `Back to ${prior.name}` : '');
    const backLabel = prior ? `Back to ${prior.name}` : '';
    this.backNode.setAttribute('aria-label', backLabel);
    this.backNode.title = backLabel;
    this.backNode.dataset.hint = backLabel;
    this.filterButton.hidden = !!exact || !!this.context.overlap;
    this.renderMenu(model, view === 'list');
    this.renderFilters(model);
    const choices = this.filtered(model.choices);
    this.selected = exact ? ref(exact) : model.choices.find(choice => sameBinding(choice, this.selected));
    const scope = this.context.side ? `${this.context.side === 'left' ? 'Left' : 'Right'} overflow` : '';
    const count = `${choices.length} ${choices.length === 1 ? 'binding' : 'bindings'}`;
    const hidden = model.overflowPorts;
    text(this.status, exact ? '' : [scope, count, hidden === undefined ? '' : `${hidden} hidden ${hidden === 1 ? 'port' : 'ports'}`].filter(Boolean).join(' · '));
    this.status.hidden = !!exact;
    this.detail.hidden = !exact;
    if (exact) this.renderDetail(exact);
    this.syncAgeTimer(!!exact);
    this.empty.hidden = !!exact || choices.length > 0;
    text(this.empty, this.filter || this.kind ? 'No bindings match this filter.' : 'No bindings in this view.');
    this.list.hidden = !!exact || !choices.length;
    const focused = restore?.focus ?? (preserveFocusedBinding ? this.rendered.find(choice => choice.id === active?.dataset.bindingId) : undefined);
    const focusedRow = focused instanceof HTMLElement ? undefined : focused;
    this.renderPage(exact ? [] : choices, focusedRow);
    this.refreshNavigation();
    if (restore && this.page === restore.page) {
      this.body.scrollTop = restore.scroll.body;
      this.panel.scrollTop = restore.scroll.panel;
    }
    if (hadFocus && (restore || active && !this.focusable(active))) {
      this.focus(focused);
    }
  }

  private publish(userAction: boolean, clearTrace = false): void {
    // Canvas trace publication may call refresh() synchronously. Complete the
    // current transition first; the initiating operation reads the new model.
    this.runAction(() => clearTrace ? this.actions.inspectionChanged?.(this.context, userAction, true)
      : this.actions.inspectionChanged?.(this.context, userAction));
  }

  private runAction<T>(action: () => T): T {
    const previous = this.selecting;
    this.selecting = true;
    try { return action(); }
    finally { this.selecting = previous; }
  }

  private filtered(choices: readonly BindingChoice[], filter = this.filter, kind = this.kind): readonly BindingChoice[] {
    const query = filter.trim().toLocaleLowerCase();
    if (!query && !kind) return choices;
    return choices.filter(choice => (!kind || choice.kind === kind) && (!query || choice.accessibleName.toLocaleLowerCase().includes(query)));
  }

  private renderPage(choices: readonly BindingChoice[], focused?: BindingRef): void {
    this.pageCount = Math.ceil(choices.length / BINDINGS_PER_PAGE);
    this.page = Math.min(this.page, Math.max(0, this.pageCount - 1));
    const index = focused ? choices.findIndex(item => sameBinding(item, focused)) : -1;
    if (index >= 0) this.page = Math.floor(index / BINDINGS_PER_PAGE);
    const start = this.page * BINDINGS_PER_PAGE;
    const page = choices.slice(start, start + BINDINGS_PER_PAGE);
    const view = JSON.stringify([this.context?.nodeId, this.temporary, !!this.context?.overlap]);
    const rows = new Map<string, BindingRow>();
    for (const choice of page) {
      const existing = view === this.rowView ? this.rows.get(choice.id) : undefined;
      const row = existing && sameBinding(choice, existing.binding) ? existing : this.row(choice);
      this.updateRow(row, choice);
      const { button } = row;
      if (this.temporary) button.removeAttribute('aria-pressed');
      else button.setAttribute('aria-pressed', String(sameBinding(choice, this.selected)));
      rows.set(choice.id, row);
    }
    // Remove stale assignments but do not detach or move unchanged rows. A
    // discovery publication can arrive between the two halves of a click.
    for (const row of this.rows.values()) {
      if (rows.get(row.binding.id) !== row) row.item.remove();
    }
    let cursor = this.list.firstElementChild;
    for (const { item } of rows.values()) {
      if (item === cursor) cursor = cursor.nextElementSibling;
      else this.list.insertBefore(item, cursor);
    }
    this.rowView = view;
    this.rows = rows;
    this.rendered = page;
    this.pagination.hidden = this.pageCount < 2;
    this.previous.disabled = this.page === 0;
    this.next.disabled = this.page + 1 >= this.pageCount;
    text(this.pageText, `${start + 1}–${Math.min(start + BINDINGS_PER_PAGE, choices.length)} of ${choices.length}`);
  }

  private row(choice: BindingChoice): BindingRow {
    const binding = ref(choice);
    const item = document.createElement('li');
    const button = this.button('', () => { if (button.isConnected) this.activate(binding); });
    button.classList.add('canvas-binding-row', 'nodel-list-item');
    button.dataset.bindingId = choice.id;
    const kind = part('span', `canvas-binding-kind canvas-binding-kind-${choice.kind ?? 'untyped'}`);
    kind.append(glyph(choice.kind ?? 'follow'));
    const names = part('span', 'canvas-binding-flow');
    const title = part('span', 'canvas-binding-row-title');
    const secondary = part('span', 'canvas-binding-row-peer');
    const evidence = part('span', 'canvas-binding-row-evidence');
    const fault = part('span', 'canvas-binding-fault');
    fault.setAttribute('aria-hidden', 'true');
    const peer = document.createElement('span');
    // Keep both evidence states two lines tall so promotion also preserves hit positions.
    secondary.append(evidence, peer);
    names.append(title, secondary);
    button.append(kind, names, fault, glyph('next'));
    item.append(button);
    return { binding, item, button, title, peer, evidence, fault };
  }

  private updateRow(row: BindingRow, choice: BindingChoice): void {
    const fault = bindingRuntimeListFault(choice.historical ? undefined : this.actions.sample?.(choice), choice.kind);
    row.fault.hidden = !fault;
    text(row.fault, fault?.glyph ?? '');
    row.fault.setAttribute('aria-label', fault?.marker ?? '');
    row.button.dataset.fault = String(!!fault);
    this.setEvidenceInk(row.button, fault?.ink);
    row.button.title = fault?.button ?? '';
    if (fault) row.button.setAttribute('aria-description', fault.button);
    else row.button.removeAttribute('aria-description');
    if (row.button.getAttribute('aria-label') !== choice.accessibleName) {
      row.button.setAttribute('aria-label', choice.accessibleName);
      row.button.dataset.hint = choice.accessibleName;
    }
    row.evidence.hidden = !choice.historical;
    text(row.evidence, choice.historical ? `${LAST_KNOWN} · ` : '');
    if (this.context?.overlap) {
      text(row.title, `${choice.from.nodeName} / ${choice.from.endpointName}`);
      text(row.peer, `→ ${choice.to.nodeName} / ${choice.to.endpointName}`);
    } else {
      const self = choice.from.nodeId !== undefined && choice.from.nodeId === choice.to.nodeId;
      const fromHere = self ? choice.from.owner || !choice.to.owner : this.context?.nodeId === choice.from.nodeId;
      const near = fromHere ? choice.from : choice.to;
      const peer = fromHere ? choice.to : choice.from;
      text(row.title, choice.alias ?? near.endpointName);
      text(row.peer, `${self ? '↻' : fromHere ? '→' : '←'} ${self ? peer.endpointName : peer.nodeName}`);
    }
  }

  private diagnosticKey(nodeId: string | undefined): string | undefined {
    if (nodeId === undefined) return;
    return this.actions.diagnosticKey ? this.actions.diagnosticKey(nodeId) : nodeId;
  }

  private age(at: number | undefined): string {
    if (at === undefined || !Number.isFinite(at)) return 'not recorded';
    const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  }

  private formatLocalTime(at: number): string {
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined, {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }).format(date) : 'time unavailable';
  }

  private setTime(element: HTMLTimeElement, label: string, at: number | undefined): void {
    if (at === undefined || !Number.isFinite(at)) {
      element.textContent = '';
      element.hidden = true;
      element.removeAttribute('datetime');
      element.removeAttribute('title');
      element.removeAttribute('aria-label');
      return;
    }
    const date = new Date(at);
    element.hidden = false;
    element.textContent = `${label} ${this.formatLocalTime(at)}`;
    if (!Number.isFinite(date.getTime())) {
      element.removeAttribute('datetime');
      element.removeAttribute('title');
      element.setAttribute('aria-label', `${label} time unavailable`);
      return;
    }
    const exact = date.toLocaleString();
    element.dateTime = date.toISOString();
    element.title = exact;
    element.setAttribute('aria-label', `${label} ${exact}`);
  }

  private updateDiagnosticsStatus(): void {
    const key = this.context && this.diagnosticKey(this.context.nodeId);
    const owner = key ? this.actions.diagnostics?.()?.owners.get(key) : undefined;
    const address = owner?.address;
    this.addressDisclosure.hidden = !address;
    this.addressContent.replaceChildren();
    const presence = !owner ? 'Presence unconfirmed' : owner.checking ? 'Checking' : owner.unavailable ? 'Inspection unavailable'
      : owner.presence ? presenceLabels[owner.presence] : owner.lastConfirmedAt === undefined ? 'Presence unconfirmed' : 'Present';
    const fault = owner?.samples.find(bindingRuntimeFault);
    const stamp = owner?.lastConfirmedAt;
    const model = this.context ? this.actions.read(this.context, this.temporary) : undefined;
    const saved = model?.savedMap;
    this.diagnosticsLabel.textContent = saved?.label ?? `${presence}${fault ? ' · Wiring fault' : ''}`;
    this.setTime(this.diagnosticsTime, saved ? 'Last seen' : 'Last confirmed', saved?.lastSeenAt ?? stamp);
    this.diagnosticsCoverage.textContent = owner?.eligible ? `${owner.samples.length}/${owner.eligible} sampled` : '';
    this.diagnosticsCoverage.hidden = !owner?.eligible;
    this.diagnosticsStatus.dataset.state = owner?.presence ?? (owner?.unavailable ? 'unavailable' : owner?.checking ? 'checking' : owner?.lastConfirmedAt === undefined ? 'unknown' : 'present');
    const availability = owner?.unavailable ? `Inspection unavailable. Last attempt ${this.age(owner.lastAttempt)}.` : owner?.checking ? 'Owner check in progress.' :
      owner ? `Last owner check ${this.age(owner.lastRead ?? owner.lastAttempt)}.` : 'No owner check recorded yet. Current node presence is unconfirmed; refresh or retry bindings to check this owner.';
    const coverage = owner?.eligible ? `Runtime status coverage: ${owner.samples.length}/${owner.eligible} sampled.` : 'No runtime status samples yet.';
    this.diagnosticsDetailContent.replaceChildren();
    const detail = document.createElement('p');
    detail.textContent = [saved ? `Node status: ${presence}.` : '', availability,
      stamp === undefined ? '' : `Last confirmed ${this.formatLocalTime(stamp)}.`,
      fault ? `Latest reported reason: ${fault.reason}.` : '', coverage].filter(Boolean).join(' ');
    this.diagnosticsDetailContent.append(detail);
    if (saved?.scope) {
        const scope = document.createElement('p');
        scope.textContent = `Scan scope: ${saved.scope}`;
        this.diagnosticsDetailContent.append(scope);
    }
    if (!address) return;
    const state = addressStateLabel(address.state);
    const summary = document.createElement('p');
    summary.className = 'canvas-binding-address-summary';
    summary.textContent = `${state}${address.selected ? ` · Selected ${address.selected}` : ''}${address.checkedAt !== undefined ? ` · Checked ${this.age(address.checkedAt)}` : ''}`;
    this.addressContent.append(summary);
    for (const item of address.alternatives) {
      const detail = document.createElement('p');
      detail.className = 'canvas-binding-address-item';
      const host = item.host === 'reachable' ? 'host responded' : item.host === 'unreachable' ? 'host check unsuccessful' : item.host === 'checking' ? 'host check in progress' : 'host not checked';
      const configuration = item.configuration === 'complete' ? 'bindings readable'
        : item.configuration === 'partial' ? 'partial bindings'
          : item.configuration === 'timeout' ? 'configuration timed out'
            : item.configuration === 'transport' ? 'configuration request failed'
              : item.configuration === 'invalid-data' || item.configuration === 'unreadable' ? 'configuration unreadable'
                : item.configuration === 'unattempted' ? 'not checked' : item.configuration === 'comparison-limit' ? 'comparison limited' : item.configuration;
      detail.textContent = `${item.address} · ${host} · ${configuration}${item.source ? ` (${item.source})` : ''}`;
      this.addressContent.append(detail);
    }
    if (address.reason) {
      const reasonDetail = document.createElement('p');
      reasonDetail.className = 'canvas-binding-address-reason';
      reasonDetail.textContent = `Reason: ${addressReasonLabel(address.reason)}.`;
      this.addressContent.append(reasonDetail);
    }
    if (address.alternatives.some(item => item.host === 'reachable' && item.configuration !== 'complete')) {
      const caveat = document.createElement('p');
      caveat.className = 'canvas-binding-address-caveat';
      caveat.textContent = 'A host response does not establish readable topology bindings. Cross-origin topology reads require readable, redirect-safe responses; a generic request failure does not identify the cause.';
      this.addressContent.append(caveat);
    }
  }

  private updateWiringStatus(choice: BindingChoice): void {
    // Historical assignments never borrow current-owner evidence, even when an
    // identical alias happens to exist in the live report.
    const sample = choice.historical ? undefined : this.actions.sample?.(choice);
    this.recheckBinding.hidden = !this.actions.diagnostics || choice.kind === undefined || !choice.alias;
    const view = bindingRuntimePresentation(!!choice.historical, this.actions.healthChecksEnabled?.() !== false, choice.kind,
      sample && { sample, age: this.age(sample.checkedAt) });
    text(this.wiringStatus, view.text);
    this.wiringStatus.dataset.state = view.state;
    this.wiringStatus.dataset.fault = String(!!view.ink);
    this.setEvidenceInk(this.wiringStatus, view.ink);
    // Fault text uses the renderer's already resolved forced-colour palette.
    this.wiringStatus.style.forcedColorAdjust = view.ink ? 'none' : '';
    if (view.aria) this.wiringStatus.setAttribute('aria-label', view.aria);
    else this.wiringStatus.removeAttribute('aria-label');
  }

  private setEvidenceInk(element: HTMLElement, role?: keyof WireInkPalette): void {
    if (role) element.style.setProperty('--canvas-binding-evidence-ink', `var(--canvas-binding-ink-${role})`);
    else element.style.removeProperty('--canvas-binding-evidence-ink');
  }

  /** Update diagnostics ink and text without rebuilding the inspector or moving focus. */
  refreshDiagnostics(changed: ReadonlySet<string>, presenceChanged?: ReadonlySet<string>): void {
    if (!this.context || !changed.size) return;
    const contextKey = this.diagnosticKey(this.context.nodeId);
    const exact = this.context.binding ? this.readExact(this.context) : undefined;
    const exactKey = exact ? this.diagnosticKey(exact.ownerId ?? exact.from.nodeId) : undefined;
    if (contextKey && changed.has(contextKey)) this.updateDiagnosticsStatus();
    if (exact && exactKey && changed.has(exactKey)) this.updateWiringStatus(exact);
    for (const choice of this.rendered) {
      const key = this.diagnosticKey(choice.ownerId ?? choice.from.nodeId);
      const row = key && changed.has(key) ? this.rows.get(choice.id) : undefined;
      if (row && sameBinding(choice, row.binding)) this.updateRow(row, choice);
    }
    if (presenceChanged?.size) {
      if (contextKey && presenceChanged.has(contextKey)) {
        const model = this.actions.read(this.context, this.temporary);
        if (model) this.syncHost(model);
      }
      this.refreshNavigation();
    }
  }

  private refreshOwnerBindings(): void {
    const context = this.context;
    if (!context || context.binding || context.overlap) return;
    const key = this.diagnosticKey(context.nodeId);
    if (key) this.actions.diagnostics?.()?.refresh(key);
  }

  private refreshExactBinding(): void {
    const context = this.context;
    const choice = context?.binding && this.readExact(context);
    if (!context || !choice) { this.refresh(); return; }
    const key = this.diagnosticKey(choice.ownerId ?? context.nodeId);
    if (key) this.actions.diagnostics?.()?.refresh(key);
  }

  private syncAgeTimer(visibleDetail: boolean): void {
    if (!visibleDetail || this.ageSuspended) { this.stopAgeTimer(); return; }
    this.ageTimer ??= setInterval(() => {
      if (!this.context?.binding) return;
      const current = this.readExact(this.context);
      if (current) this.updateWiringStatus(current);
    }, 1000);
  }

  private stopAgeTimer(): void {
    if (this.ageTimer === undefined) return;
    clearInterval(this.ageTimer);
    this.ageTimer = undefined;
  }

  private renderDetail(choice: BindingChoice): void {
    this.detailKind.className = `canvas-binding-kind canvas-binding-kind-${choice.kind ?? 'untyped'}`;
    const kind = choice.kind === 'action' ? 'Action · calls' : choice.kind === 'event' ? 'Event · delivers to' : 'Binding · directed connection';
    if (this.detailKind.dataset.kind !== kind) {
      this.detailKind.dataset.kind = kind;
      this.detailKind.replaceChildren(glyph(choice.kind ?? 'follow'), document.createTextNode(kind));
    }
    text(this.detailTitle, choice.alias ?? `${choice.from.endpointName} → ${choice.to.endpointName}`);
    this.updateWiringStatus(choice);
    this.connection = this.actions.connection?.(choice);
    for (const [end, names, nodeName, description, button, legacy] of [
      ['from', this.fromName, this.fromNodeName, this.fromEndpointName, this.source, this.connection?.source],
      ['to', this.toName, this.toNodeName, this.toEndpointName, this.destination, this.connection?.destination]
    ] as const) {
      const endpoint = choice[end];
      const label = this.actions.navigate ? `Locate ${end === 'from' ? 'source' : 'destination'}: ${endpoint.nodeName} / ${endpoint.endpointName}`
        : end === 'from' ? 'Go to source' : 'Go to destination';
      const fullName = `${endpoint.nodeName} / ${endpoint.endpointName}${endpoint.owner ? ' · Owner' : ''}`;
      text(nodeName, endpoint.nodeName);
      nodeName.title = endpoint.nodeName;
      nodeName.dataset.hint = endpoint.nodeName;
      nodeName.setAttribute('aria-label', endpoint.nodeName);
      text(description, `${endpoint.endpointName}${endpoint.owner ? ' · Owner' : ''}`);
      description.title = fullName;
      description.dataset.hint = fullName;
      names.dataset.hint = fullName;
      if (button.getAttribute('aria-label') !== label) iconButton(button, 'locate', label, label);
      // The peer's single target is Follow; the subject does not need a
      // second Locate control when navigation is available either.
      button.hidden = !!this.actions.navigate || !legacy;
      button.disabled = endpoint.available === false;
    }
    const peer = this.peerEnd(choice);
    const endpoint = peer && choice[peer];
    const self = choice.from.nodeId !== undefined && choice.from.nodeId === choice.to.nodeId;
    const peerCard = peer === 'from' ? this.fromCard : this.toCard;
    this.follow.hidden = !this.actions.navigate || !endpoint;
    this.follow.disabled = !endpoint || endpoint.available === false;
    const followLabel = endpoint ? self ? `Follow to ${endpoint.endpointName}` : `Follow ${endpoint.nodeName}` : 'Follow endpoint';
    iconButton(this.follow, 'locate', followLabel, followLabel);
    this.follow.title = followLabel;
    // Follow is the only target control when navigation is available.
    if (peer && this.follow.parentElement !== peerCard) peerCard.append(this.follow);
    else if (!peer && this.follow.parentElement) this.follow.remove();
    const unavailable = this.actions.navigate ? [choice.from, choice.to].filter(item => item.available === false).map(item => item.nodeName) : [];
    const notPresent = unavailable.length > 0;
    this.unavailable.hidden = !notPresent;
    text(this.unavailable, notPresent ? `${[...new Set(unavailable)].join(', ')} not yet on the map.` : '');
    for (const button of [this.follow, this.source, this.destination]) {
      if (notPresent && button.disabled) button.setAttribute('aria-describedby', this.unavailable.id);
      else if (button.getAttribute('aria-describedby') === this.unavailable.id) button.removeAttribute('aria-describedby');
    }
    text(this.evidence, choice.historical ? LAST_KNOWN : '');
    this.evidence.hidden = !choice.historical;
    text(this.connectionDetail, this.connection?.detail ?? '');
    this.connectionDetail.hidden = !this.connection?.detail;
    this.toggle.hidden = !this.connection?.toggle;
    if (this.connection?.toggle) {
      text(this.toggle, this.connection.toggle.label);
      this.toggle.setAttribute('aria-pressed', String(this.connection.toggle.active));
    }
    const neighbors = this.detailNeighbors(choice);
    this.detailsNavigation.hidden = false;
    this.previousBinding.disabled = !neighbors[0];
    this.nextBinding.disabled = !neighbors[1];
  }

  private renderFilters(model: ChooserModel): void {
    const { side, direction, role } = this.context!;
    this.filters.hidden = this.filterButton.hidden || this.auxiliary !== 'filter';
    this.filterButton.setAttribute('aria-expanded', String(!this.filters.hidden));
    const active = [this.filter.trim() && 'text', this.kind, side && `${side} overflow`, direction, role].filter(Boolean);
    this.filterButton.dataset.active = String(active.length > 0);
    this.filterButton.dataset.hint = active.length ? `Filter: ${active.join(' · ')}` : 'Filter';
    this.scopes.hidden = !side && !model.overflowBySide.left && !model.overflowBySide.right;
    this.all.setAttribute('aria-pressed', String(!side));
    for (const [button, value] of [[this.left, 'left'], [this.right, 'right']] as const) {
      const hidden = model.overflowBySide[value];
      button.hidden = !hidden && value !== side;
      const name = value === 'left' ? 'Left overflow' : 'Right overflow';
      text(button, `${name} (+${hidden})`);
      button.setAttribute('aria-label', `${name}: ${hidden} hidden ${hidden === 1 ? 'port' : 'ports'}`);
      button.setAttribute('aria-pressed', String(side === value && !direction && !role));
    }
    for (const [button, value, name] of [[this.above, 'above', 'Above window'], [this.below, 'below', 'Below window']] as const) {
      const hidden = model.overflowDirections?.[value] ?? 0;
      button.hidden = !side || !hidden && direction !== value;
      text(button, `${name} (+${hidden})`);
      button.setAttribute('aria-label', `${name}: ${hidden} hidden ports`);
      button.setAttribute('aria-pressed', String(direction === value && !role));
    }
    for (const [button, value, name] of [[this.aliases, 'alias', 'Remote aliases'], [this.locals, 'local', 'Local endpoints']] as const) {
      const hidden = model.overflowRoles?.[value] ?? 0;
      button.hidden = !side || !hidden && role !== value;
      text(button, `${name} (+${hidden})`);
      button.setAttribute('aria-label', `${name}: ${hidden} hidden ports`);
      button.setAttribute('aria-pressed', String(role === value));
    }
  }

  private renderMenu(model: ChooserModel, list: boolean): void {
    const sizing = model.footprintMode !== undefined || model.canExpand || model.canCompact;
    const diagnosticsAvailable = !!this.actions.diagnostics;
    this.menu.hidden = !list || (!sizing && !model.savedMap && !diagnosticsAvailable);
    this.nodeMenu.hidden = this.menu.hidden || (this.auxiliary !== 'menu' && this.auxiliary !== 'size');
    this.sizeButton.hidden = !sizing;
    this.sizing.hidden = !sizing || this.auxiliary !== 'size';
    this.menu.setAttribute('aria-expanded', String(!this.nodeMenu.hidden));
    this.sizeButton.setAttribute('aria-expanded', String(!this.sizing.hidden));
    this.automatic.hidden = this.custom.hidden = this.customRowsLabel.hidden = this.customMinus.hidden = this.customPlus.hidden = model.footprintMode === undefined;
    this.expand.hidden = model.footprintMode === undefined && !model.canExpand;
    this.compact.hidden = model.footprintMode === undefined && !model.canCompact;
    for (const [button, mode] of [[this.automatic, 'auto'], [this.expand, 'expand'], [this.compact, 'compact'], [this.custom, 'custom']] as const) {
      if (model.footprintMode) button.setAttribute('aria-pressed', String(model.footprintMode === mode));
      else button.removeAttribute('aria-pressed');
    }
    if (model.footprintRows !== undefined && this.customRows !== document.activeElement) this.customRows.value = String(model.footprintRows);
    const rows = model.footprintRows === undefined || model.fittedRows === undefined ? ''
      : `Requested ${model.footprintRows} rows; fitted ${model.fittedRows}. Hidden ports remain available in overflow.`;
    text(this.constraint, [model.footprintConstraint, rows].filter(Boolean).join(' '));
    this.constraint.hidden = !this.constraint.textContent;
    this.savedSection.hidden = !model.savedMap;
    this.savedDetail.hidden = !model.savedMap?.detail;
    text(this.savedDetail, model.savedMap?.detail ?? '');
    this.remove.hidden = !model.savedMap?.canRemove || !this.actions.forget;
    this.refreshBindings.hidden = !diagnosticsAvailable || !!this.context?.overlap;
    this.diagnosticsStatus.hidden = (!diagnosticsAvailable && !model.savedMap) || !!this.context?.overlap;
    this.diagnosticsDetails.hidden = (!diagnosticsAvailable && !model.savedMap?.scope) || !!this.context?.overlap;
    this.updateDiagnosticsStatus();
    // The detail footer stays fixed while its body scrolls.
    if (list || this.temporary) {
      this.detailsNavigation.hidden = true;
      this.detailTitle.textContent = '';
    }
  }

  private toggleAuxiliary(next: Exclude<Auxiliary, undefined>): void {
    const current = this.auxiliary;
    this.auxiliary = current === next ? next === 'size' ? 'menu' : undefined : next === 'menu' && current === 'size' ? undefined : next;
    this.refresh();
    if (next === 'filter' && this.auxiliary === 'filter') this.search.focus();
  }

  private filterChanged(): void {
    this.page = 0;
    this.refresh(false);
  }

  private scope(side?: PortSide, direction?: OverflowDirection, role?: TakeoffRole): void {
    if (!this.context || this.context.binding || this.context.overlap) return;
    const context = { nodeId: this.context.nodeId, ...(side ? { side } : {}), ...(direction ? { direction } : {}), ...(role ? { role } : {}) };
    if (sameContext(context, this.context)) return;
    this.context = context;
    this.page = 0;
    this.body.scrollTop = 0;
    if (!this.temporary) this.publish(true);
    this.refresh(false);
  }

  private select(context: ChooserContext, choice: BindingChoice, temporary: boolean): boolean {
    const before = this.context;
    return this.runAction(() => this.actions.select(context, choice, temporary)) && this.context === before && this.temporary === temporary;
  }

  private activate(binding: BindingRef): void {
    const context = this.context;
    if (!context || context.binding) return;
    const model = this.actions.read(context, this.temporary);
    const choices = this.filtered(model?.choices ?? []);
    const choice = choices.find(item => sameBinding(item, binding));
    if (!choice) { this.refresh(); return; }
    const focus = this.panel.contains(document.activeElement);
    const origin = this.snapshot();
    const suspended = this.suspended;
    if (!this.select(context, choice, this.temporary)) { this.refresh(); return; }
    if (context.overlap) {
      this.suspended = undefined;
      this.temporary = false;
      this.actions.previewOverlap?.(undefined);
      const nodeId = choice.ownerId ?? context.nodeId;
      if (suspended?.context.nodeId !== nodeId) this.history.length = 0;
      this.overflowOrder = undefined;
      this.listOrigin = suspended && !suspended.context.binding && suspended.context.nodeId === nodeId ? suspended : this.defaultOrigin({ nodeId, binding: ref(choice) });
      this.openDetail({ nodeId, binding: ref(choice) }, focus);
    } else if (this.temporary) {
      // Overflow chooses a wire to trace/reveal; it isn't a new inspection.
      this.restoreInspection(true, choice);
    } else {
      // Capture the exact row and list position before select can reveal a port
      // and thereby change the scoped list synchronously.
      this.listOrigin = { ...origin, focus: ref(choice) };
      this.overflowOrder = context.side ? choices.map(ref) : undefined;
      this.openDetail({ nodeId: context.nodeId, binding: ref(choice) }, true);
    }
  }

  private openDetail(context: ChooserContext, focus: boolean, subjectEnd?: BindingEnd): void {
    this.useView({ ...this.defaultView(context), subjectEnd });
    this.render(false);
    if (this.context === context) this.publish(true);
    if (focus && this.open && !this.temporary && this.context?.nodeId === context.nodeId) this.heading.focus({ preventScroll: true });
  }

  private detailNeighbors(binding: BindingRef, choices = this.originChoices(binding).choices): [BindingChoice | undefined, BindingChoice | undefined] {
    const index = choices.findIndex(choice => sameBinding(choice, binding));
    return index >= 0 ? [choices[index - 1], choices[index + 1]] : [undefined, undefined];
  }

  private originChoices(binding: BindingRef): { choices: readonly BindingChoice[]; context?: ChooserContext } {
    const origin = this.listOrigin;
    if (!origin) return { choices: [] };
    const scoped = this.filtered(this.actions.read(origin.context, false)?.choices ?? [], origin.filter, origin.kind);
    if (!this.overflowOrder || scoped.some(choice => sameBinding(choice, binding))) return { choices: scoped, context: origin.context };
    const context = { nodeId: origin.context.nodeId };
    const current = this.filtered(this.actions.read(context, false)?.choices ?? [], origin.filter, origin.kind);
    const byId = new Map(current.map(choice => [choice.id, choice]));
    const choices = this.overflowOrder.flatMap(binding => {
      const choice = byId.get(binding.id);
      return choice && sameBinding(choice, binding) ? [choice] : [];
    });
    return { choices, context };
  }

  private stepBinding(delta: -1 | 1): void {
    const context = this.context;
    const origin = this.listOrigin;
    const binding = context?.binding;
    if (!context || !origin || !binding || !this.readExact(context)) { this.refresh(); return; }
    const adjacent = this.originChoices(binding);
    const choice = this.detailNeighbors(binding, adjacent.choices)[delta < 0 ? 0 : 1];
    if (!choice || !adjacent.context || !this.select(adjacent.context, choice, false)) { this.refresh(); return; }
    this.openDetail({ nodeId: context.nodeId, binding: ref(choice) }, false);
    if (this.context?.binding) {
      const forward = delta > 0 ? this.nextBinding : this.previousBinding;
      const backward = delta > 0 ? this.previousBinding : this.nextBinding;
      this.focus(forward.disabled ? backward : forward);
    }
  }

  private readExact(context: ChooserContext): BindingChoice | undefined {
    const binding = context.binding;
    if (!binding) return;
    return this.actions.read(context, false)?.choices.find(choice => sameBinding(choice, binding)) ??
      this.unavailablePeerChoice(this.actions.read({ nodeId: context.nodeId }, false), binding);
  }

  private unavailablePeerChoice(model: ChooserModel | undefined, binding: BindingRef): BindingChoice | undefined {
    // Older renderers may reject an exact read until both cards are mounted.
    // The subject's incident list can still prove this exact association.
    return model?.choices.find(choice => sameBinding(choice, binding) && (choice.from.available === false || choice.to.available === false));
  }

  private backToList(): void {
    if (!this.context?.binding) return;
    const old = this.context;
    const origin = this.listOrigin ?? this.defaultOrigin(old);
    const live = this.readExact(old);
    const selected = live && this.actions.isTraced(live) ? ref(live) : undefined;
    const next = { ...origin, selected, focus: live ? ref(live) : origin.focus };
    this.listOrigin = undefined;
    this.overflowOrder = undefined;
    this.useView(next);
    this.publish(true); // Deliberately do not close the valid directed trace.
    if (this.context !== next.context || this.temporary) return;
    this.render(false, next);
    if (this.open) this.focus(next.focus, true);
  }

  private peerEnd(choice: BindingChoice): BindingEnd | undefined {
    const nodeId = this.context?.nodeId;
    if (!nodeId) return;
    if (choice.from.nodeId === nodeId && choice.to.nodeId === nodeId) {
      return otherEnd(this.subjectEnd ?? (choice.to.owner ? 'to' : 'from'));
    }
    if (choice.from.nodeId === nodeId) return 'to';
    return choice.to.nodeId === nodeId ? 'from' : undefined;
  }

  private locate(end: BindingEnd): void {
    const choice = this.context?.binding && this.readExact(this.context);
    if (!choice || choice[end].available === false) { this.refresh(); return; }
    if (this.actions.navigate) this.navigateTo(choice, end, false);
    else if (end === 'from') this.connection?.source?.();
    else this.connection?.destination?.();
  }

  private followPeer(): void {
    const context = this.context;
    const choice = context?.binding && this.readExact(context);
    const end = choice && this.peerEnd(choice);
    if (!choice || !end) { this.refresh(); return; }
    this.navigateTo(choice, end, true);
  }

  private navigateTo(choice: BindingChoice, end: BindingEnd, follow: boolean): void {
    const context = this.context;
    const peer = choice[end];
    if (!context || peer.available === false || !this.actions.navigate || !peer.nodeId) { this.refresh(); return; }
    const switchesSubject = follow || peer.nodeId !== context.nodeId;
    const view = this.snapshot();
    const camera = switchesSubject ? this.actions.camera?.() : undefined;
    const step = { view, origin: this.listOrigin, name: this.nodeName.textContent ?? context.nodeId, camera: camera && { ...camera }, overflowOrder: this.overflowOrder };
    if (!this.runAction(() => this.actions.navigate!(choice, end))) {
      this.reportBindingChange(follow ? 'This endpoint could not be followed.' : 'This endpoint could not be located.');
      this.refresh();
      return;
    }
    if (this.context !== context) return;
    if (!switchesSubject) { this.subjectEnd = end; this.refresh(); return; }
    this.history.push(step);
    if (this.history.length > FOLLOW_HISTORY_LIMIT) this.history.shift();
    const next = { nodeId: peer.nodeId, binding: ref(choice) };
    this.listOrigin = this.defaultOrigin(next);
    this.overflowOrder = undefined;
    this.openDetail(next, true, end);
  }

  private unavailableMessage(binding: BindingRef): string {
    return this.actions.bindingUnavailable?.(binding) ?? 'This binding is no longer available.';
  }

  private backFollow(userAction: boolean): boolean {
    const focused = this.panel.contains(document.activeElement);
    const previous = this.context;
    let step: FollowStep | undefined;
    while ((step = this.history.pop())) {
      const { view, origin, camera, overflowOrder } = step;
      const list = origin ?? this.defaultOrigin(view.context);
      const binding = view.context.binding ?? view.selected;
      const choice = binding && this.readExact({ nodeId: view.context.nodeId, binding });
      // Validate the subject separately from the wire. Missing subjects are
      // skipped, while missing/reassigned wires return to the saved list.
      if (!choice && !this.actions.read(list.context, false)) continue;
      const selected = choice && this.select({ nodeId: view.context.nodeId }, choice, false);
      if (this.context !== previous || this.temporary) return true;
      const bindingLost = !!binding && !selected;
      const next = bindingLost ? { ...list, selected: undefined,
        feedback: choice ? 'This binding could not be restored.' : this.unavailableMessage(binding) } : view;
      this.listOrigin = next.context.binding ? origin : undefined;
      this.overflowOrder = next.context.binding ? overflowOrder : undefined;
      this.useView(next);
      this.publish(userAction, bindingLost);
      if (this.context !== next.context || this.temporary) return true;
      const end = selected && next.context.binding ? next.subjectEnd : undefined;
      if (camera) this.runAction(() => end ? this.actions.restoreCamera?.(camera, end) : this.actions.restoreCamera?.(camera));
      if (this.context !== next.context || this.temporary) return true;
      this.render(false, next);
      if (focused && this.open) this.focus(next.focus);
      return true;
    }
    return false;
  }

  private bindingButton(binding?: BindingRef): HTMLButtonElement | undefined {
    const row = binding && this.rows.get(binding.id);
    return row && sameBinding(row.binding, binding) ? row.button : undefined;
  }

  private focusable(target: HTMLElement): boolean {
    return target.isConnected && !target.closest('[hidden], :disabled');
  }

  private focus(saved?: InspectorView['focus'], revealRow = false): void {
    const target = saved instanceof HTMLElement ? saved : this.bindingButton(saved);
    const focus = target && this.focusable(target) ? target : this.heading;
    focus.focus({ preventScroll: true });
    if (revealRow && focus.dataset.bindingId !== undefined) focus.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  dismiss(restore = true): boolean {
    const current = this.auxiliary;
    if (current && this.context) {
      const focused = this.panel.contains(document.activeElement);
      this.auxiliary = current === 'size' ? 'menu' : undefined;
      this.render(false);
      if (restore && focused) {
        const trigger = current === 'size' ? this.sizeButton : current === 'menu' ? this.menu : this.filterButton;
        this.focus(trigger);
        trigger.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }
      return true;
    }
    return this.restoreInspection(restore);
  }

  private restoreInspection(restore: boolean, chosen?: BindingChoice): boolean {
    if (!this.context) return false;
    const saved = this.suspended;
    const focused = this.panel.contains(document.activeElement);
    if (!this.temporary || !saved) { this.close(restore); return true; }
    const overlap = this.context.overlap;
    this.suspended = undefined;
    this.temporary = false;
    if (overlap) this.actions.previewOverlap?.(undefined);
    const { binding, nodeId } = saved.context;
    // Keep the original subject, but never restore an exact detail for a wire
    // the canvas no longer traces. A different choice may be incident here.
    const validButUntraced = binding && !this.actions.isTraced(binding) && this.readExact(saved.context);
    const view = validButUntraced ? this.listOrigin ?? this.defaultOrigin({ nodeId }) : saved;
    const selected = chosen ?? view.selected;
    const next = { ...view, selected: selected && this.actions.isTraced(selected) ? selected : undefined };
    if (validButUntraced) {
      this.listOrigin = undefined;
      this.overflowOrder = undefined;
    }
    this.useView(next);
    if (next.context !== saved.context) this.publish(!!chosen);
    if (this.context !== next.context || this.temporary) return true;
    this.render(false, next);
    if (restore && focused && this.open) this.focus(next.focus);
    return true;
  }

  dismissTemporary(): void { if (this.temporary) this.restoreInspection(false); }

  close(restore = true): void {
    this.stopAgeTimer();
    if (!this.context) return;
    const inspecting = this.inspecting;
    const overlap = this.context.overlap;
    const binding = this.context.binding ?? this.suspended?.context.binding;
    const focused = this.panel.contains(document.activeElement);
    const returnFocus = this.returnFocus;
    this.context = undefined;
    this.suspended = undefined;
    this.listOrigin = undefined;
    this.history.length = 0;
    this.overflowOrder = undefined;
    this.temporary = false;
    this.returnFocus = undefined;
    this.panel.hidden = true;
    this.syncHost();
    this.refreshNavigation();
    if (overlap) this.actions.previewOverlap?.(undefined);
    if (binding) this.actions.closeExact?.(binding);
    if (inspecting) this.actions.inspectionChanged?.(undefined, true);
    if (restore && focused) this.actions.restoreFocus(returnFocus);
  }

  destroy(): void { this.close(false); document.removeEventListener('pointerdown', this.outsidePointer); this.panel.remove(); }

  private readonly outsidePointer = (event: PointerEvent) => {
    if (event.target instanceof Element && event.target.closest('[data-remembered-confirmation]')) return;
    if (!(event.target instanceof Node) || this.panel.contains(event.target)) return;
    if (this.temporary) this.restoreInspection(false);
    else if (this.auxiliary) { this.auxiliary = undefined; this.refresh(); }
  };

  private readonly focusOut = (event: FocusEvent) => {
    if (!this.selecting && this.temporary && event.relatedTarget instanceof Node && !this.panel.contains(event.relatedTarget) &&
        !(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('[data-remembered-confirmation]'))) this.restoreInspection(false);
  };

  private readonly keyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape' && !event.repeat) {
      event.preventDefault();
      this.dismiss();
      return;
    }
    // Preserve native field editing, select handling, and numeric stepping.
    if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) return;
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      if (this.pagination.hidden) return;
      event.preventDefault();
      this.turn(event.key === 'PageDown' ? 1 : -1);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.target !== this.heading && !(event.target instanceof HTMLElement && event.target.dataset.bindingId)) return;
      const buttons = [...this.list.querySelectorAll('button')];
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.findIndex(button => button === document.activeElement);
      const next = index < 0 ? event.key === 'ArrowDown' ? 0 : buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length;
      buttons[next]?.focus();
    }
  };

  private turn(delta: number): void {
    const next = this.page + delta;
    if (next < 0 || next >= this.pageCount) return;
    this.page = next;
    this.body.scrollTop = 0;
    this.refresh(false);
    this.heading.focus();
  }

  private resize(mode: 'auto' | 'expand' | 'compact'): void {
    if (!this.context || this.context.binding || this.temporary) return;
    text(this.feedback, this.actions.resizeFootprint?.(this.context, { mode }) ?? this.actions.resize(this.context, mode));
    this.refresh();
  }

  private stepCustom(delta: number): void {
    const parsed = Number(this.customRows.value);
    const current = Number.isSafeInteger(parsed) ? parsed : 0;
    this.customRows.value = String(Math.max(0, Math.min(MAX_PHYSICAL_PORT_ROWS, current + delta)));
    this.applyCustom();
  }

  private applyCustom(): void {
    if (!this.context || this.context.binding || this.temporary) return;
    const rows = this.customRows.valueAsNumber;
    if (!Number.isSafeInteger(rows) || rows < 0 || rows > MAX_PHYSICAL_PORT_ROWS) {
      text(this.feedback, `Enter a whole number from 0 to ${MAX_PHYSICAL_PORT_ROWS}.`);
      this.customRows.focus();
      return;
    }
    text(this.feedback, this.actions.resizeFootprint
      ? this.actions.resizeFootprint(this.context, { mode: 'custom', rows })
      : 'Custom sizing is not available in this renderer.');
    this.refresh();
  }
}

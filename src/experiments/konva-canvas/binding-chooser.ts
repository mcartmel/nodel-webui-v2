import type { FixtureEdge, FixtureNode, FixturePort, PortSide } from './fixture';
import { MAX_PHYSICAL_PORT_ROWS, type CustomFootprintRequest, type FootprintMode, type OverflowDirection, type TakeoffRole } from './card-footprint';

export const BINDINGS_PER_PAGE = 8;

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
      accessibleName: `${kindName}: ${endpointName(source)} to ${endpointName(destination)}${edge.historical ? ' · Last-known, unconfirmed' : ''}`
    });
  }
  return choices.sort((a, b) => a.accessibleName < b.accessibleName ? -1 : a.accessibleName > b.accessibleName ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

interface ChooserModel {
  name: string;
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
  savedMap?: { canRemove: boolean; detail: string };
}

interface ChooserActions {
  read(context: ChooserContext, temporary: boolean): ChooserModel | undefined;
  select(context: ChooserContext, choice: BindingChoice, temporary: boolean): boolean;
  isTraced(binding: Pick<BindingChoice, 'id' | 'identity'>): boolean;
  connection?(choice: BindingChoice): { detail: string; source?: () => void; destination?: () => void; toggle?: { label: string; active: boolean; run: () => void } } | undefined;
  closeExact?(binding: NonNullable<ChooserContext['binding']>): void;
  /** All validated overlap choices, not just the rendered page; undefined releases the preview. */
  previewOverlap?(choices: readonly BindingChoice[] | undefined): void;
  resize(context: ChooserContext, mode: 'auto' | 'expand' | 'compact'): string;
  /** Implemented by renderers adopting strict Custom row sizing. */
  resizeFootprint?(context: ChooserContext, request: FootprintResizeRequest): string;
  restoreFocus(previous: HTMLElement | undefined): void;
  forget?(context: ChooserContext): void;
}

interface InspectorView {
  context: ChooserContext;
  page: number;
  scroll: number;
  selected: BindingChoice | undefined;
  focused: Pick<BindingChoice, 'id' | 'identity'> | undefined;
}

function sameBinding(a: Pick<BindingChoice, 'id' | 'identity'>, b?: Pick<BindingChoice, 'id' | 'identity'>): boolean {
  return a.id === b?.id && a.identity === b.identity;
}

/** One nonmodal surface. A temporary chooser never rewrites the inspector's view. */
export class BindingChooser {
  private readonly panel = document.createElement('section');
  private readonly heading = document.createElement('h2');
  private readonly nodeName = document.createElement('p');
  private readonly status = document.createElement('p');
  private readonly list = document.createElement('ol');
  private readonly detail = document.createElement('p');
  private readonly connectionDetail = document.createElement('p');
  private readonly connectionActions = document.createElement('div');
  private readonly source = this.button('Go to source', () => this.connection?.source?.());
  private readonly destination = this.button('Go to destination', () => this.connection?.destination?.());
  private readonly toggle = this.button('', () => this.connection?.toggle?.run());
  private connection: ReturnType<NonNullable<ChooserActions['connection']>>;
  private readonly back = this.button('Back to all bindings', () => {
    if (this.context?.binding) this.inspect({ nodeId: this.context.nodeId }, true);
    else if (this.context) {
      this.selected = undefined;
      if (this.context.side) this.scope();
      else this.refresh();
      (this.list.querySelector('button') ?? this.heading).focus({ preventScroll: true });
    }
  });
  private readonly scopes = document.createElement('div');
  private readonly all = this.button('All bindings', () => this.scope());
  private readonly left = this.button('Left overflow', () => this.scope('left'));
  private readonly right = this.button('Right overflow', () => this.scope('right'));
  private readonly above = this.button('Above window', () => this.scope(this.context?.side, 'above'));
  private readonly below = this.button('Below window', () => this.scope(this.context?.side, 'below'));
  private readonly aliases = this.button('Remote aliases', () => this.scope(this.context?.side, this.context?.direction, 'alias'));
  private readonly locals = this.button('Local endpoints', () => this.scope(this.context?.side, this.context?.direction, 'local'));
  private readonly pagination = document.createElement('div');
  private readonly pageText = document.createElement('p');
  private readonly feedback = document.createElement('p');
  private readonly constraint = document.createElement('p');
  private readonly previous = this.button('Previous page', () => this.turn(-1));
  private readonly next = this.button('Next page', () => this.turn(1));
  private readonly expand = this.button('Fit all ports', () => this.resize('expand'));
  private readonly compact = this.button('Compact', () => this.resize('compact'));
  private readonly automatic = this.button('Auto', () => this.resize('auto'));
  private readonly custom = this.button('Custom', () => this.applyCustom());
  private readonly customRows = document.createElement('input');
  private readonly customRowsLabel = document.createElement('label');
  private readonly customMinus = this.button('−', () => this.stepCustom(-1));
  private readonly customPlus = this.button('+', () => this.stepCustom(1));
  private readonly dismissButton = this.button('Close', () => this.dismiss());
  private readonly savedDetail = document.createElement('p');
  private readonly remove = this.button('Remove from saved map', () => { if (this.context) this.actions.forget?.(this.context); });
  private page = 0;
  private pageCount = 0;
  private context: ChooserContext | undefined;
  private rendered: readonly BindingChoice[] = [];
  private selected: BindingChoice | undefined;
  private temporary = false;
  private suspended: InspectorView | undefined;
  private returnFocus: HTMLElement | undefined;
  private lastFocusedBinding: BindingChoice | undefined;
  private selecting = false;

  constructor(host: HTMLElement, private readonly actions: ChooserActions) {
    this.panel.hidden = true;
    this.panel.className = 'canvas-binding-chooser';
    this.panel.id = 'topology-binding-chooser';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-labelledby', 'topology-binding-heading topology-binding-node-name');
    this.panel.setAttribute('aria-describedby', 'topology-binding-count');
    const header = document.createElement('header');
    header.className = 'canvas-binding-header';
    this.heading.id = 'topology-binding-heading';
    this.heading.textContent = 'Connection details';
    this.heading.tabIndex = -1;
    header.append(this.heading, this.dismissButton);
    this.nodeName.className = 'canvas-binding-node-name';
    this.nodeName.id = 'topology-binding-node-name';
    this.status.id = 'topology-binding-count';
    this.pageText.id = 'topology-binding-page';
    this.pageText.setAttribute('aria-live', 'polite');
    this.feedback.setAttribute('role', 'status');
    this.constraint.setAttribute('aria-live', 'polite');
    this.scopes.className = 'canvas-binding-actions';
    this.scopes.append(this.all, this.left, this.right, this.above, this.below, this.aliases, this.locals);
    this.pagination.className = 'canvas-binding-actions';
    this.pagination.append(this.previous, this.pageText, this.next);
    const actionsRow = document.createElement('div');
    actionsRow.className = 'canvas-binding-actions';
    this.savedDetail.hidden = this.remove.hidden = true;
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
    actionsRow.append(this.automatic, this.compact, this.expand, this.custom, this.customMinus, this.customRowsLabel, this.customPlus, this.remove);
    this.detail.className = 'canvas-binding-detail';
    this.detail.setAttribute('aria-live', 'polite');
    this.connectionDetail.setAttribute('aria-live', 'polite');
    this.connectionActions.className = 'canvas-binding-actions';
    this.connectionActions.append(this.source, this.destination, this.toggle);
    this.panel.append(header, this.nodeName, this.status, this.savedDetail, this.detail, this.connectionDetail, this.connectionActions,
      this.back, this.scopes, this.list, this.pagination, this.feedback, this.constraint, actionsRow);
    this.panel.addEventListener('keydown', this.keyDown);
    this.panel.addEventListener('focusin', event => {
      const target = event.target;
      if (!this.temporary && target instanceof HTMLElement) this.lastFocusedBinding = this.rendered.find(choice => choice.id === target.dataset.bindingId);
    });
    this.panel.addEventListener('focusout', this.focusOut);
    document.addEventListener('pointerdown', this.outsidePointer);
    host.append(this.panel);
  }

  private button(label: string, activate: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', activate);
    return button;
  }

  get open(): boolean { return this.context !== undefined; }
  get inspecting(): boolean { return this.open && !this.temporary || this.suspended !== undefined; }
  inspect(context: ChooserContext, focus = false): void {
    // Replacing the list with exact details can remove the focused binding
    // row. Capture its owner before rendering, not the resulting body focus.
    const active = document.activeElement;
    const opener = focus && active instanceof HTMLElement && active !== document.body && !this.panel.contains(active) ? active : undefined;
    if (this.temporary) this.dismiss(false);
    const current = this.context;
    if (current?.nodeId === context.nodeId && current.binding?.id === context.binding?.id &&
        current.binding?.identity === context.binding?.identity) {
      this.refresh();
    } else this.show(context);
    if (focus && this.open) {
      if (opener) this.returnFocus = opener;
      this.heading.focus({ preventScroll: true });
    }
  }

  choose(context: ChooserContext, focus = false): void {
    if (this.context && !this.temporary) this.suspended = {
      context: this.context, page: this.page, scroll: this.panel.scrollTop, selected: this.selected, focused: this.lastFocusedBinding
    };
    if (this.context?.overlap && !context.overlap) this.actions.previewOverlap?.(undefined);
    this.temporary = true;
    this.show(context);
    if (focus && this.open) this.heading.focus({ preventScroll: true });
  }

  private show(context: ChooserContext): void {
    if (this.context?.binding && !this.temporary) this.actions.closeExact?.(this.context.binding);
    this.context = context;
    this.page = 0;
    this.selected = undefined;
    if (!this.temporary) this.lastFocusedBinding = undefined;
    this.panel.scrollTop = 0;
    this.feedback.textContent = '';
    this.refresh(false);
    this.panel.hidden = !this.context;
  }

  refreshIf(affected: (context: ChooserContext) => boolean): void {
    if (this.context && affected(this.context)) this.refresh();
  }

  clearBindingHighlight(): void {
    if (this.selected && !this.context?.binding) { this.selected = undefined; this.refresh(); }
    if (this.suspended && !this.suspended.context.binding) this.suspended.selected = undefined;
  }

  refresh(preserveFocusedBinding = true): void {
    if (!this.context) return;
    const model = this.actions.read(this.context, this.temporary);
    if (!model) { this.dismiss(this.panel.contains(document.activeElement)); return; }
    const { name, choices, overflowPorts, canExpand, canCompact } = model;
    if (this.context.overlap) this.actions.previewOverlap?.(choices);
    const exact = this.context.binding !== undefined;
    this.selected = exact ? choices[0] : choices.find(choice => sameBinding(choice, this.selected));
    const detail = this.selected;
    this.detail.hidden = !detail;
    this.back.hidden = !detail;
    const description = detail ? `${detail.accessibleName}${detail.alias === undefined ? '' : ` · Alias: ${detail.alias}`}${detail.ownerName ? ` · Owner: ${detail.ownerName}` : ''}${detail.historical ? '' : detail.kind ? ' · Current' : ' · Synthetic connection'}` : '';
    if (this.detail.textContent !== description) this.detail.textContent = description;
    this.connection = detail ? this.actions.connection?.(detail) : undefined;
    const connectionText = this.connection?.detail ?? '';
    if (this.connectionDetail.textContent !== connectionText) this.connectionDetail.textContent = connectionText;
    this.connectionDetail.hidden = !connectionText;
    this.source.hidden = !this.connection?.source;
    this.destination.hidden = !this.connection?.destination;
    this.toggle.hidden = !this.connection?.toggle;
    if (this.connection?.toggle) {
      this.toggle.textContent = this.connection.toggle.label;
      this.toggle.setAttribute('aria-pressed', String(this.connection.toggle.active));
    }
    this.connectionActions.hidden = this.source.hidden && this.destination.hidden && this.toggle.hidden;
    if ([this.source, this.destination, this.toggle].some(button => button.hidden && button === document.activeElement)) this.heading.focus({ preventScroll: true });
    const { side, direction, role } = this.context;
    const scope = this.context.overlap ? 'overlapping wire targets' : side ? `${side} overflow${direction ? ` ${direction}` : ''}${role ? ` · ${role === 'alias' ? 'remote aliases' : 'local endpoints'}` : ''}` : 'ports and bindings';
    this.nodeName.textContent = name;
    const count = `${choices.length} ${choices.length === 1 ? 'binding' : 'bindings'}`;
    this.status.textContent = exact ? 'Exact binding' : overflowPorts === undefined
      ? `${scope} · ${count}`
      : `${this.temporary ? 'Choose an exact binding · ' : ''}${scope} · ${overflowPorts} hidden ${overflowPorts === 1 ? 'port' : 'ports'} · ${count}`;
    for (const [button, side] of [[this.left, 'left'], [this.right, 'right']] as const) {
      const hidden = model.overflowBySide[side];
      button.hidden = hidden === 0;
      button.textContent = `${side === 'left' ? 'Left' : 'Right'} overflow (+${hidden})`;
      button.setAttribute('aria-label', `${side === 'left' ? 'Left' : 'Right'} overflow: ${hidden} hidden ${hidden === 1 ? 'port' : 'ports'}`);
      button.setAttribute('aria-pressed', String(this.context.side === side && !direction && !role));
    }
    for (const [button, direction] of [[this.above, 'above'], [this.below, 'below']] as const) {
      const hidden = model.overflowDirections?.[direction] ?? 0;
      button.hidden = hidden === 0;
      button.textContent = `${direction === 'above' ? 'Above' : 'Below'} window (+${hidden})`;
      button.setAttribute('aria-pressed', String(this.context.direction === direction && !this.context.role));
    }
    for (const [button, role] of [[this.aliases, 'alias'], [this.locals, 'local']] as const) {
      const hidden = model.overflowRoles?.[role] ?? 0;
      button.hidden = hidden === 0;
      button.textContent = `${role === 'alias' ? 'Remote aliases' : 'Local endpoints'} (+${hidden})`;
      button.setAttribute('aria-pressed', String(this.context.role === role));
    }
    this.scopes.hidden = exact || !!this.context.overlap || !this.context.side && !model.overflowBySide.left && !model.overflowBySide.right;
    this.all.setAttribute('aria-pressed', String(this.context.side === undefined));
    const active = document.activeElement as HTMLElement | null;
    this.savedDetail.hidden = !model.savedMap;
    this.savedDetail.textContent = model.savedMap?.detail ?? '';
    this.remove.hidden = !model.savedMap?.canRemove;
    if (active === this.remove && this.remove.hidden) this.heading.focus({ preventScroll: true });
    const focused = preserveFocusedBinding ? this.rendered.find(choice => choice.id === active?.dataset.bindingId) : undefined;
    this.pageCount = exact ? 0 : Math.ceil(choices.length / BINDINGS_PER_PAGE);
    this.page = Math.min(this.page, Math.max(0, this.pageCount - 1));
    if (focused) {
      const focusedIndex = choices.findIndex(choice => sameBinding(choice, focused));
      if (focusedIndex >= 0) this.page = Math.floor(focusedIndex / BINDINGS_PER_PAGE);
    }
    const start = this.page * BINDINGS_PER_PAGE;
    const page = exact ? [] : choices.slice(start, start + BINDINGS_PER_PAGE);
    if (page.length !== this.rendered.length || page.some((item, index) => {
      const previous = this.rendered[index];
      return item.id !== previous?.id || item.identity !== previous?.identity || item.kind !== previous?.kind || item.accessibleName !== previous?.accessibleName ||
        item.from.nodeName !== previous?.from.nodeName || item.from.endpointName !== previous?.from.endpointName ||
        item.from.locality !== previous?.from.locality || item.from.owner !== previous?.from.owner ||
        item.to.nodeName !== previous?.to.nodeName || item.to.endpointName !== previous?.to.endpointName ||
        item.to.locality !== previous?.to.locality || item.to.owner !== previous?.to.owner;
    })) {
      this.rendered = page;
      this.list.replaceChildren(...page.map((choice) => {
        const item = document.createElement('li');
        const button = this.button('', () => {
          if (!button.isConnected || !this.context) return;
          const temporary = this.temporary;
          const selectionContext = this.context;
          const suspended = this.suspended;
          const hadPanelFocus = this.panel.contains(document.activeElement);
          this.selecting = true;
          let selected: boolean;
          try { selected = this.actions.select(selectionContext, choice, temporary); }
          finally { this.selecting = false; }
          if (!selected) return;
          if (selectionContext.overlap) {
            this.suspended = undefined;
            this.temporary = false;
            this.actions.previewOverlap?.(undefined);
            this.context = { nodeId: choice.ownerId ?? selectionContext.nodeId, binding: choice };
            this.page = 0;
            this.selected = choice;
            this.refresh(false);
            this.lastFocusedBinding = undefined;
            if (hadPanelFocus && this.open) this.heading.focus({ preventScroll: true });
          } else if (temporary) {
            // A trace update may synchronously reconcile bindings. Preserve
            // the temporary transaction's snapshot until it is committed.
            this.context = selectionContext;
            this.suspended = suspended;
            this.temporary = true;
            this.restoreInspection(true, choice);
          } else {
            this.inspect({ nodeId: choice.ownerId ?? selectionContext.nodeId, binding: choice }, true);
          }
        });
        button.dataset.bindingId = choice.id;
        button.setAttribute('aria-label', choice.accessibleName);
        if (!choice.kind) button.classList.add('canvas-binding-untyped');
        else {
          const type = document.createElement('span');
          type.className = `canvas-binding-kind canvas-binding-kind-${choice.kind}`;
          type.textContent = choice.kind === 'action' ? 'Action call' : 'Event delivery';
          if (choice.historical) type.textContent += ' · Last-known';
          button.append(type);
        }
        const flow = document.createElement('span');
        flow.className = 'canvas-binding-flow';
        for (const [index, endpoint] of [choice.from, choice.to].entries()) {
          if (index) {
            const arrow = document.createElement('span');
            arrow.className = 'canvas-binding-arrow';
            arrow.setAttribute('aria-hidden', 'true');
            arrow.textContent = '→';
            flow.append(arrow);
          }
          const line = document.createElement('span');
          line.className = 'canvas-binding-endpoint';
          if (endpoint.locality) {
            const symbol = document.createElement('span');
            symbol.className = `canvas-binding-symbol canvas-binding-symbol-${endpoint.locality}`;
            symbol.setAttribute('aria-hidden', 'true');
            symbol.textContent = endpoint.locality === 'remote' ? '○' : '●';
            line.append(symbol);
          }
          const names = document.createElement('span');
          names.className = 'canvas-binding-names';
          const node = document.createElement('span');
          node.className = 'canvas-binding-endpoint-node';
          node.textContent = endpoint.nodeName;
          const port = document.createElement('span');
          port.className = 'canvas-binding-endpoint-name';
          port.textContent = endpoint.endpointName;
          names.append(node, port);
          line.append(names);
          if (endpoint.owner) {
            const owner = document.createElement('span');
            owner.className = 'canvas-binding-owner';
            owner.textContent = 'Owner';
            line.append(owner);
          }
          flow.append(line);
        }
        button.append(flow);
        item.append(button);
        return item;
      }));
    }
    for (const button of this.list.querySelectorAll('button')) {
      if (this.temporary) button.removeAttribute('aria-pressed');
      else button.setAttribute('aria-pressed', String(button.dataset.bindingId === detail?.id));
    }
    this.list.start = start + 1;
    this.pagination.hidden = this.pageCount < 2;
    this.previous.disabled = this.page === 0;
    this.next.disabled = this.page + 1 >= this.pageCount;
    const pageLabel = `Page ${this.page + 1} of ${this.pageCount}`;
    if (this.pageCount && this.pageText.textContent !== pageLabel) this.pageText.textContent = pageLabel;
    this.automatic.hidden = this.custom.hidden = this.customRowsLabel.hidden = this.customMinus.hidden = this.customPlus.hidden = model.footprintMode === undefined;
    this.expand.hidden = model.footprintMode === undefined && !canExpand;
    this.compact.hidden = model.footprintMode === undefined && !canCompact;
    for (const [button, mode] of [[this.automatic, 'auto'], [this.expand, 'expand'], [this.compact, 'compact'], [this.custom, 'custom']] as const) {
      if (model.footprintMode) button.setAttribute('aria-pressed', String(model.footprintMode === mode));
      else button.removeAttribute('aria-pressed');
    }
    if (model.footprintRows !== undefined && this.customRows !== document.activeElement) this.customRows.value = String(model.footprintRows);
    this.customRows.max = String(MAX_PHYSICAL_PORT_ROWS);
    this.automatic.disabled = model.footprintMode === 'auto';
    const sizingDetail = model.footprintRows === undefined || model.fittedRows === undefined ? ''
      : `Requested ${model.footprintRows} rows; fitted ${model.fittedRows}. Empty rows are reserved space; hidden ports remain available in overflow.`;
    const constraint = [model.footprintConstraint, sizingDetail].filter(Boolean).join(' ');
    this.constraint.hidden = !constraint;
    if (this.constraint.textContent !== constraint) this.constraint.textContent = constraint;
    if (focused && !active?.isConnected) {
      (this.bindingButton(focused) ?? this.heading).focus({ preventScroll: true });
    } else if ((active === this.expand && this.expand.hidden) || (active === this.compact && this.compact.hidden) || (active === this.automatic && this.automatic.disabled)) {
      (model.footprintMode ? this.expand : canExpand ? this.expand : canCompact ? this.compact : this.heading).focus({ preventScroll: true });
    }
  }

  private bindingButton(binding?: Pick<BindingChoice, 'id' | 'identity'>): HTMLButtonElement | undefined {
    const index = this.rendered.findIndex(choice => sameBinding(choice, binding));
    return index < 0 ? undefined : this.list.querySelectorAll('button')[index];
  }

  dismiss(restore = true): boolean { return this.restoreInspection(restore); }

  private restoreInspection(restore: boolean, chosen?: BindingChoice): boolean {
    if (!this.context) return false;
    const saved = this.suspended;
    const focused = this.panel.contains(document.activeElement);
    const overlap = this.context.overlap;
    if (!this.temporary || !saved) { this.close(restore); return true; }
    this.suspended = undefined;
    this.temporary = false;
    if (overlap) this.actions.previewOverlap?.(undefined);
    const { binding, nodeId } = saved.context;
    // Keep the original subject, but never restore an exact detail for a wire
    // the canvas no longer traces. A different choice may be incident here.
    this.context = binding && !this.actions.isTraced(binding) ? { nodeId } : saved.context;
    this.page = saved.page;
    const selected = chosen ?? saved.selected;
    this.selected = selected && this.actions.isTraced(selected) ? selected : undefined;
    this.refresh(false);
    this.lastFocusedBinding = this.rendered.find(choice => sameBinding(choice, saved.focused));
    this.panel.scrollTop = saved.scroll;
    if (restore && focused && this.open) {
      (this.bindingButton(saved.focused) ?? this.heading).focus({ preventScroll: true });
    }
    return true;
  }

  dismissTemporary(): void { if (this.temporary) this.dismiss(false); }

  close(restore = true): void {
    if (!this.context) return;
    const { overlap, binding } = this.context;
    const focused = this.panel.contains(document.activeElement);
    const returnFocus = this.returnFocus;
    this.context = undefined;
    this.suspended = undefined;
    this.temporary = false;
    this.returnFocus = undefined;
    this.lastFocusedBinding = undefined;
    this.panel.hidden = true;
    if (overlap) this.actions.previewOverlap?.(undefined);
    if (binding) this.actions.closeExact?.(binding);
    if (restore && focused) this.actions.restoreFocus(returnFocus);
  }

  destroy(): void { this.close(false); document.removeEventListener('pointerdown', this.outsidePointer); this.panel.remove(); }

  private readonly outsidePointer = (event: PointerEvent) => {
    if (this.temporary && event.target instanceof Node && !this.panel.contains(event.target)) this.dismiss(false);
  };

  private readonly focusOut = (event: FocusEvent) => {
    if (!this.selecting && this.temporary && event.relatedTarget instanceof Node && !this.panel.contains(event.relatedTarget) &&
        !(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('[data-remembered-confirmation]'))) this.dismiss(false);
  };

  private readonly keyDown = (event: KeyboardEvent) => {
    // Let browser-native spinbutton arrow handling update the requested row
    // count; the inspector's list navigation only applies outside form fields.
    if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement && event.target.type === 'number') return;
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      this.turn(event.key === 'PageDown' ? 1 : -1);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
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
    this.refresh(false);
    (this.list.querySelector('button') ?? this.heading).focus();
  }

  private scope(side?: PortSide, direction?: OverflowDirection, role?: TakeoffRole): void {
    if (!this.context || this.context.overlap || this.context.side === side && this.context.direction === direction && this.context.role === role) return;
    this.show({ nodeId: this.context.nodeId, ...(side ? { side } : {}), ...(direction ? { direction } : {}), ...(role ? { role } : {}) });
    this.heading.focus({ preventScroll: true });
  }

  private resize(mode: 'auto' | 'expand' | 'compact'): void {
    if (!this.context) return;
    this.feedback.textContent = this.actions.resizeFootprint?.(this.context, { mode }) ?? this.actions.resize(this.context, mode);
    this.refresh();
  }

  private stepCustom(delta: number): void {
    const parsed = Number(this.customRows.value);
    const current = Number.isSafeInteger(parsed) ? parsed : 0;
    this.customRows.value = String(Math.max(0, Math.min(MAX_PHYSICAL_PORT_ROWS, current + delta)));
    this.applyCustom();
  }

  private applyCustom(): void {
    if (!this.context) return;
    const rows = this.customRows.valueAsNumber;
    if (!Number.isSafeInteger(rows) || rows < 0 || rows > MAX_PHYSICAL_PORT_ROWS) {
      this.feedback.textContent = `Enter a whole number from 0 to ${MAX_PHYSICAL_PORT_ROWS}.`;
      this.customRows.focus();
      return;
    }
    this.feedback.textContent = this.actions.resizeFootprint
      ? this.actions.resizeFootprint(this.context, { mode: 'custom', rows })
      : 'Custom sizing is not available in this renderer.';
    this.refresh();
  }
}

import type { FixtureEdge, FixtureNode, FixturePort, PortSide } from './fixture';
import type { OverflowDirection, TakeoffRole } from './card-footprint';

export const BINDINGS_PER_PAGE = 8;

export interface BindingChoice {
  id: string;
  /** Human-facing kind; synthetic edges deliberately remain untyped. */
  kind?: 'action' | 'event';
  from: BindingChoiceEndpoint;
  to: BindingChoiceEndpoint;
  accessibleName: string;
  historical?: boolean;
}
export interface BindingChoiceEndpoint {
  nodeName: string;
  endpointName: string;
  locality?: 'local' | 'remote';
  owner: boolean;
}
type OverflowScope = { side?: PortSide; direction?: OverflowDirection; role?: TakeoffRole };
export interface ChooserContext extends OverflowScope { nodeId: string }

export function bindingEndpointMatches(card: FixtureNode, endpoint: FixtureEdge['from'], scope: OverflowScope): boolean {
  if (endpoint.nodeId !== card.id) return false;
  if (!scope.side) return true;
  const attachment = card.footprint?.attachment(endpoint.portId);
  return attachment?.side === scope.side && 'role' in attachment &&
    (!scope.direction || scope.direction === attachment.direction) && (!scope.role || scope.role === attachment.role);
}

/** One row per native wire, never per takeoff. Event owner can be the destination. */
export function bindingChoices(
  card: FixtureNode, edges: Iterable<FixtureEdge>, nodes: ReadonlyMap<string, FixtureNode>, filter?: PortSide | OverflowScope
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
    const from = bindingEndpointMatches(card, edge.from, scope);
    const to = bindingEndpointMatches(card, edge.to, scope);
    if (!from && !to) continue;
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
      ...(edge.bindingKind ? { kind: edge.bindingKind } : {}),
      from: source,
      to: destination,
      ...(edge.historical ? { historical: true } : {}),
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
  savedMap?: { canRemove: boolean; detail: string };
}

interface ChooserActions {
  read(context: ChooserContext): ChooserModel | undefined;
  select(context: ChooserContext, edgeId: string): void;
  resize(context: ChooserContext, mode: 'expand' | 'compact'): string;
  restoreFocus(context: ChooserContext): void;
  forget?(context: ChooserContext): void;
}

/** One transient nonmodal dialog; paginating never creates an unbounded list of native controls. */
export class BindingChooser {
  private readonly panel = document.createElement('section');
  private readonly heading = document.createElement('h2');
  private readonly nodeName = document.createElement('p');
  private readonly status = document.createElement('p');
  private readonly list = document.createElement('ol');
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
  private readonly previous = this.button('Previous page', () => this.turn(-1));
  private readonly next = this.button('Next page', () => this.turn(1));
  private readonly expand = this.button('Expand ports', () => this.resize('expand'));
  private readonly compact = this.button('Compact ports', () => this.resize('compact'));
  private readonly dismiss = this.button('Close', () => this.close());
  private readonly savedDetail = document.createElement('p');
  private readonly remove = this.button('Remove from saved map', () => { if (this.context) this.actions.forget?.(this.context); });
  private page = 0;
  private pageCount = 0;
  private context: ChooserContext | undefined;
  private rendered: readonly BindingChoice[] = [];

  constructor(host: HTMLElement, private readonly actions: ChooserActions) {
    this.panel.hidden = true;
    this.panel.className = 'canvas-binding-chooser';
    this.panel.id = 'topology-binding-chooser';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-labelledby', 'topology-binding-heading topology-binding-node-name');
    this.panel.setAttribute('aria-describedby', 'topology-binding-count');
    this.heading.id = 'topology-binding-heading';
    this.heading.textContent = 'Connection details';
    this.heading.tabIndex = -1;
    this.nodeName.className = 'canvas-binding-node-name';
    this.nodeName.id = 'topology-binding-node-name';
    this.status.id = 'topology-binding-count';
    this.pageText.id = 'topology-binding-page';
    this.pageText.setAttribute('aria-live', 'polite');
    this.feedback.setAttribute('role', 'status');
    this.scopes.className = 'canvas-binding-actions';
    this.scopes.append(this.all, this.left, this.right, this.above, this.below, this.aliases, this.locals);
    this.pagination.className = 'canvas-binding-actions';
    this.pagination.append(this.previous, this.pageText, this.next);
    const actionsRow = document.createElement('div');
    actionsRow.className = 'canvas-binding-actions';
    this.savedDetail.hidden = this.remove.hidden = true;
    actionsRow.append(this.expand, this.compact, this.remove, this.dismiss);
    this.panel.append(this.heading, this.nodeName, this.status, this.savedDetail, this.scopes, this.list, this.pagination, this.feedback, actionsRow);
    this.panel.addEventListener('keydown', this.keyDown);
    this.panel.addEventListener('focusout', this.focusOut);
    host.append(this.panel);
  }

  private button(label: string, activate: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', activate);
    return button;
  }

  open(context: ChooserContext): void {
    this.context = context;
    this.page = 0;
    this.feedback.textContent = '';
    this.refresh(false);
    if (!this.context) return;
    this.panel.hidden = false;
    this.heading.focus({ preventScroll: true });
    document.addEventListener('pointerdown', this.outsidePointer);
  }

  refresh(preserveFocusedBinding = true): void {
    if (!this.context) return;
    const model = this.actions.read(this.context);
    if (!model) { this.close(false); return; }
    const { name, choices, overflowPorts, canExpand, canCompact } = model;
    const { side, direction, role } = this.context;
    const scope = side ? `${side} overflow${direction ? ` ${direction}` : ''}${role ? ` · ${role === 'alias' ? 'remote aliases' : 'local endpoints'}` : ''}` : 'ports and bindings';
    this.nodeName.textContent = name;
    const count = `${choices.length} ${choices.length === 1 ? 'binding' : 'bindings'}`;
    this.status.textContent = overflowPorts === undefined
      ? `${scope} · ${count}`
      : `${scope} · ${overflowPorts} hidden ${overflowPorts === 1 ? 'port' : 'ports'} · ${count}`;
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
    this.scopes.hidden = !this.context.side && !model.overflowBySide.left && !model.overflowBySide.right;
    this.all.setAttribute('aria-pressed', String(this.context.side === undefined));
    const active = document.activeElement as HTMLElement | null;
    this.savedDetail.hidden = !model.savedMap;
    this.savedDetail.textContent = model.savedMap?.detail ?? '';
    this.remove.hidden = !model.savedMap?.canRemove;
    if (active === this.remove && this.remove.hidden) this.heading.focus({ preventScroll: true });
    const focusWire = active?.dataset.bindingId;
    this.pageCount = Math.ceil(choices.length / BINDINGS_PER_PAGE);
    this.page = Math.min(this.page, Math.max(0, this.pageCount - 1));
    if (preserveFocusedBinding && focusWire) {
      const focusedIndex = choices.findIndex(choice => choice.id === focusWire);
      if (focusedIndex >= 0) this.page = Math.floor(focusedIndex / BINDINGS_PER_PAGE);
    }
    const start = this.page * BINDINGS_PER_PAGE;
    const page = choices.slice(start, start + BINDINGS_PER_PAGE);
    if (page.length !== this.rendered.length || page.some((item, index) => {
      const previous = this.rendered[index];
      return item.id !== previous?.id || item.kind !== previous?.kind || item.accessibleName !== previous?.accessibleName ||
        item.from.nodeName !== previous?.from.nodeName || item.from.endpointName !== previous?.from.endpointName ||
        item.from.locality !== previous?.from.locality || item.from.owner !== previous?.from.owner ||
        item.to.nodeName !== previous?.to.nodeName || item.to.endpointName !== previous?.to.endpointName ||
        item.to.locality !== previous?.to.locality || item.to.owner !== previous?.to.owner;
    })) {
      this.rendered = page;
      this.list.replaceChildren(...page.map((choice) => {
        const item = document.createElement('li');
        const button = this.button('', () => {
          if (!this.context) return;
          this.actions.select(this.context, choice.id);
          this.close();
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
    this.list.start = start + 1;
    this.pagination.hidden = this.pageCount < 2;
    this.previous.disabled = this.page === 0;
    this.next.disabled = this.page + 1 >= this.pageCount;
    const pageLabel = `Page ${this.page + 1} of ${this.pageCount}`;
    if (this.pageCount && this.pageText.textContent !== pageLabel) this.pageText.textContent = pageLabel;
    this.expand.hidden = !canExpand;
    this.compact.hidden = !canCompact;
    if (focusWire && !active?.isConnected) {
      const buttons = [...this.list.querySelectorAll('button')];
      (buttons.find(button => button.dataset.bindingId === focusWire) ?? buttons[0] ?? this.heading).focus({ preventScroll: true });
    } else if ((active === this.expand && !canExpand) || (active === this.compact && !canCompact)) {
      (canExpand ? this.expand : canCompact ? this.compact : this.heading).focus({ preventScroll: true });
    }
  }

  close(restore = true): void {
    if (!this.context) return;
    const context = this.context;
    this.context = undefined;
    this.panel.hidden = true;
    document.removeEventListener('pointerdown', this.outsidePointer);
    if (restore) this.actions.restoreFocus(context);
  }

  destroy(): void { this.close(false); this.panel.remove(); }

  private readonly outsidePointer = (event: PointerEvent) => {
    if (event.target instanceof Node && !this.panel.contains(event.target)) this.close(false);
  };

  private readonly focusOut = (event: FocusEvent) => {
    if (event.relatedTarget instanceof Node && !this.panel.contains(event.relatedTarget) &&
        !(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('[data-remembered-confirmation]'))) this.close(false);
  };

  private readonly keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    } else if (event.key === 'PageDown' || event.key === 'PageUp') {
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
    if (!this.context || this.context.side === side && this.context.direction === direction && this.context.role === role) return;
    this.open({ nodeId: this.context.nodeId, ...(side ? { side } : {}), ...(direction ? { direction } : {}), ...(role ? { role } : {}) });
  }

  private resize(mode: 'expand' | 'compact'): void {
    if (!this.context) return;
    this.feedback.textContent = this.actions.resize(this.context, mode);
    this.refresh();
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { BINDINGS_PER_PAGE, BindingChooser, bindingChoices, bindingIdentity, currentBinding } from '../src/experiments/konva-canvas/binding-chooser';
import { CardFootprint, createCardFootprint } from '../src/experiments/konva-canvas/card-footprint';
import { NODE_WIDTH, portPoint, type FixtureEdge, type FixtureNode, type FixturePort } from '../src/experiments/konva-canvas/fixture';

function card(id: string, ports: FixturePort[]): FixtureNode {
  return { id, name: id, x: 0, y: 0, width: NODE_WIDTH, ports, footprint: createCardFootprint(ports, true, 650) };
}

function scene() {
  const publisher = card('Publisher', []);
  // A fully inspected blank owner already has its rail reserved. A later
  // publisher reference is sent straight there without creating a native slot.
  const endpoint = { id: 'published', label: '<script>now</script>', direction: 'out', side: 'right', localKind: 'local-event' } as const;
  publisher.footprint!.append([endpoint]);
  publisher.ports = [endpoint];
  const subscriber = card('Subscriber', Array.from({ length: 10 }, (_, i) => ({ id: `listen-${i}`, label: `Alias ${i}`, direction: 'in', side: 'left', localKind: 'remote-event' })));
  const edges: FixtureEdge[] = subscriber.ports.map(({ id, label }) => ({
    id, ownerId: subscriber.id, bindingKind: 'event', bindingAlias: label,
    from: { nodeId: publisher.id, portId: endpoint.id }, to: { nodeId: subscriber.id, portId: id }
  }));
  const nodes = new Map([[publisher.id, publisher], [subscriber.id, subscriber]]);
  return { publisher, subscriber, edges, nodes };
}

function overflowScene() {
  const result = scene();
  const visible = result.publisher.ports[0]!;
  const overflow = { id: 'overflow-source', label: 'Overflow source', direction: 'out', side: 'right', localKind: 'local-event' } as const;
  result.publisher.ports = [visible, overflow];
  result.publisher.footprint = new CardFootprint({ left: 0, right: 1 });
  result.publisher.footprint.append(result.publisher.ports);
  return {
    ...result,
    edges: result.edges.map(edge => ({ ...edge, from: { ...edge.from, portId: overflow.id } }))
  };
}

afterEach(() => document.body.replaceChildren());

describe('Konva overflow binding chooser', () => {
  it('keeps inspector actions while dropping route representation controls', () => {
    const { publisher, edges, nodes } = scene();
    const host = document.createElement('div');
    document.body.append(host);
    const source = vi.fn(), destination = vi.fn(), toggle = vi.fn();
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: bindingChoices(publisher, edges.slice(0, 1), nodes),
        overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => true, restoreFocus: () => undefined, resize: () => '',
      connection: () => ({ detail: 'Binding evidence remains available.', source, destination,
        toggle: { label: 'Hide connection', active: false, run: toggle } })
    });
    ui.inspect({ nodeId: publisher.id, binding: { id: edges[0]!.id, identity: bindingIdentity(edges[0]!) } });
    expect(host.textContent).toContain('Binding evidence remains available.');
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(expect.arrayContaining([
      'Go to source', 'Go to destination', 'Hide connection'
    ]));
    expect(host.querySelector('select, [class*="representation"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('button')?.click();
    ui.destroy();
  });

  it('keeps direct-style and visibility controls but removes legacy routing controls from the page', () => {
    const page = readFileSync('topology-canvas.html', 'utf8');
    expect(page).toContain('data-direct-style');
    expect(page).toContain('data-wire-visibility-choice');
    expect(page).not.toContain('data-connection-focus');
    expect(page).toContain('data-node-detail-choice');
    expect(page).not.toMatch(/data-wire-preferences|data-wire-comparison|data-router-engine|data-connection-representation|prefer-trunks|prefer-flags|schematic-view-hint|shared-channels/);
    expect(page).not.toMatch(/name="wire-style"|value="routed"|value="whole-map"/);
  });

  it('exposes labelled Custom row controls through a typed renderer callback', () => {
    const { publisher } = scene();
    const host = document.createElement('div');
    document.body.append(host);
    const resizeFootprint = vi.fn(() => 'Custom sizing saved.');
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false,
        footprintMode: 'custom', footprintRows: 24, fittedRows: 20 }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => '', resizeFootprint
    });
    ui.inspect({ nodeId: publisher.id });
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Custom physical port rows"]')!;
    expect(input.value).toBe('24');
    input.value = '25';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(resizeFootprint).toHaveBeenCalledWith({ nodeId: publisher.id }, { mode: 'custom', rows: 25 });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Custom sizing saved.');
    ui.destroy();
  });

  it('keeps the Custom numeric label visually hidden in exact-binding details', () => {
    const { publisher } = scene();
    const host = document.createElement('div');
    const style = document.createElement('style');
    style.textContent = readFileSync('src/experiments/konva-canvas/binding-chooser.css', 'utf8');
    document.head.append(style);
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => true, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id, binding: { id: 'exact', identity: 'exact' } });
    const label = host.querySelector<HTMLLabelElement>('label')!;
    expect(label.hidden).toBe(true);
    expect(getComputedStyle(label).display).toBe('none');
    ui.destroy();
    style.remove();
  });

  it('does not intercept native spinbutton arrow keys for list navigation', () => {
    const { publisher } = scene();
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false,
        footprintMode: 'custom', footprintRows: 24 }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id });
    const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    input.focus();
    for (const key of ['ArrowUp', 'ArrowDown']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    ui.destroy();
  });

  it('lists exact event bindings and their owner even when one local endpoint hosts every wire', () => {
    const { publisher, subscriber, edges, nodes } = scene();
    expect(publisher.footprint!.overflowCount('right')).toBe(0);
    const choices = bindingChoices(publisher, edges, nodes);
    expect(choices.map(choice => choice.id)).toEqual(edges.map(edge => edge.id));
    expect(choices[0]).toMatchObject({
      id: 'listen-0', kind: 'event',
      from: { nodeName: 'Publisher', endpointName: '<script>now</script>', locality: 'local', owner: false },
      to: { nodeName: 'Subscriber', endpointName: 'Alias 0', locality: 'remote', owner: true }
    });
    expect(choices[0]?.accessibleName).toBe('Event delivery: Publisher, <script>now</script> to Subscriber, Alias 0, Owner');
    expect(bindingChoices(subscriber, edges, nodes)[0]?.accessibleName).toContain('Publisher, <script>now</script> to Subscriber, Alias 0, Owner');
    expect(bindingChoices(publisher, edges, nodes, 'left')).toEqual([]);
    expect(portPoint(publisher, edges[0]!.from.portId)).toEqual(portPoint(publisher, edges[1]!.from.portId));
  });

  it('renders typed safe flow rows with endpoint shapes and owner on the actual owner side', () => {
    const { publisher, edges, nodes } = scene();
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: 'A very long <b>Publisher</b> node', choices: bindingChoices(publisher, edges.slice(0, 1), nodes), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const button = dialog.querySelector<HTMLButtonElement>('[data-binding-id="listen-0"]')!;
    expect(dialog.querySelector('h2')?.textContent).toBe('Connection details');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('A very long <b>Publisher</b> node');
    const labelledBy = dialog.getAttribute('aria-labelledby')!.split(/\s+/);
    expect(labelledBy).toContain('topology-binding-heading');
    expect(labelledBy).toContain('topology-binding-node-name');
    expect(labelledBy.map(id => dialog.querySelector(`#${id}`)?.textContent).join(' ')).toBe('Connection details A very long <b>Publisher</b> node');
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('ports and bindings · 1 binding');
    expect(button.getAttribute('aria-label')).toBe('Event delivery: Publisher, <script>now</script> to Subscriber, Alias 0, Owner');
    expect(button.textContent).toContain('Event delivery');
    expect(button.querySelectorAll('.canvas-binding-endpoint')).toHaveLength(2);
    expect(button.querySelector('.canvas-binding-symbol-local')?.textContent).toBe('●');
    expect(button.querySelector('.canvas-binding-symbol-remote')?.textContent).toBe('○');
    expect(button.querySelector('.canvas-binding-owner')?.textContent).toBe('Owner');
    expect(button.querySelector('script, b')).toBeNull();
    ui.destroy();
  });

  it('keeps untyped synthetic rows untyped and without inferred locality or ownership', () => {
    const source = card('Synthetic source', [{ id: 'out', label: 'Output', direction: 'out', side: 'right' }]);
    const target = card('Synthetic target', [{ id: 'in', label: 'Input', direction: 'in', side: 'left' }]);
    const edge: FixtureEdge = { id: 'synthetic-wire', from: { nodeId: source.id, portId: 'out' }, to: { nodeId: target.id, portId: 'in' } };
    const choice = bindingChoices(source, [edge], new Map([[source.id, source], [target.id, target]]))[0]!;
    expect(choice.kind).toBeUndefined();
    expect(choice.from).toMatchObject({ endpointName: 'Output', owner: false });
    expect(choice.from.locality).toBeUndefined();
    expect(choice.accessibleName).toBe('Binding: Synthetic source, Output to Synthetic target, Input');
  });

  it('keeps action flow order and attaches ownership to the owner endpoint', () => {
    const owner = card('Room Controller', [{ id: 'alias', label: 'Projector Power', direction: 'out', side: 'right', localKind: 'remote-action' }]);
    const target = card('Projector', [{ id: 'power', label: 'Power On', direction: 'in', side: 'left', localKind: 'local-action' }]);
    const edge: FixtureEdge = {
      id: 'action', ownerId: owner.id, bindingKind: 'action', bindingAlias: 'Projector Power',
      from: { nodeId: owner.id, portId: 'alias' }, to: { nodeId: target.id, portId: 'power' }
    };
    const choice = bindingChoices(owner, [edge], new Map([[owner.id, owner], [target.id, target]]))[0]!;
    expect(choice).toMatchObject({
      kind: 'action',
      from: { nodeName: 'Room Controller', endpointName: 'Projector Power', locality: 'remote', owner: true },
      to: { nodeName: 'Projector', endpointName: 'Power On', locality: 'local', owner: false }
    });
  });

  it('renders a self-loop owner tag only on the remote alias endpoint', () => {
    const node = card('Loop owner', [
      { id: 'alias', label: 'Loop alias', direction: 'out', side: 'right', localKind: 'remote-action' },
      { id: 'endpoint', label: 'Loop endpoint', direction: 'in', side: 'left', localKind: 'local-action' }
    ]);
    const edge: FixtureEdge = {
      id: 'self-loop', ownerId: node.id, bindingKind: 'action', bindingAlias: 'Loop alias',
      from: { nodeId: node.id, portId: 'alias' }, to: { nodeId: node.id, portId: 'endpoint' }
    };
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: node.name, choices: bindingChoices(node, [edge], new Map([[node.id, node]])), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: node.id });
    const button = host.querySelector<HTMLButtonElement>('[data-binding-id="self-loop"]')!;
    expect(button.querySelectorAll('.canvas-binding-owner')).toHaveLength(1);
    expect(button.querySelector('.canvas-binding-endpoint:first-child .canvas-binding-owner')?.textContent).toBe('Owner');
    expect(button.querySelector('.canvas-binding-endpoint:last-child .canvas-binding-owner')).toBeNull();
    ui.destroy();
  });

  it('keeps the focused exact binding visible after insertion while respecting explicit pagination', () => {
    const { publisher, subscriber, edges, nodes } = scene();
    const host = document.createElement('div');
    document.body.append(host);
    let currentEdges: FixtureEdge[] = [...edges];
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: bindingChoices(publisher, currentEdges, nodes), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const focused = dialog.querySelector<HTMLButtonElement>('[data-binding-id="listen-7"]')!;
    focused.focus();
    subscriber.ports = [...subscriber.ports, { id: 'new-alias', label: '0 New alias', direction: 'in', side: 'left', localKind: 'remote-event' }];
    currentEdges = [...currentEdges, {
      id: 'new-binding', ownerId: subscriber.id, bindingKind: 'event', bindingAlias: '0 New alias',
      from: { nodeId: publisher.id, portId: publisher.ports[0]!.id }, to: { nodeId: subscriber.id, portId: 'new-alias' }
    }];

    ui.refresh();
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('Page 2 of 2');
    expect((document.activeElement as HTMLElement).dataset.bindingId).toBe('listen-7');

    [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Previous page')!.click();
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('Page 1 of 2');
    expect((document.activeElement as HTMLElement).dataset.bindingId).not.toBe('listen-7');
    ui.destroy();
  });

  it('opens exact details with native row activation and restores the original Ports button without renderer actions', () => {
    const { publisher, edges, nodes } = scene();
    const edge = edges[0]!;
    const host = document.createElement('div');
    const ports = document.createElement('button');
    ports.textContent = 'Ports and bindings';
    document.body.append(ports, host);
    const select = vi.fn(() => true);
    const restoreFocus = vi.fn((previous: HTMLElement | undefined) => previous?.focus());
    const ui = new BindingChooser(host, {
      read: ({ binding }) => ({ name: publisher.name, choices: binding ? bindingChoices(undefined, [edge], nodes)
        : bindingChoices(publisher, edges, nodes), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select, isTraced: () => true, restoreFocus, resize: () => ''
    });
    ports.focus();
    ui.inspect({ nodeId: publisher.id }, true);
    const row = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    row.focus();
    row.click(); // Pointer, Enter and Space all activate the same native button.
    expect(select).toHaveBeenCalledExactlyOnceWith({ nodeId: publisher.id }, expect.objectContaining({ id: edge.id }), false);
    expect(row.isConnected).toBe(false);
    expect(host.querySelector('#topology-binding-count')?.textContent).toBe('Exact binding');
    expect(host.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias: Alias 0');
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Back to all bindings' && !button.hidden)).toBe(true);
    expect(document.activeElement).toBe(host.querySelector('h2'));
    ui.dismiss();
    expect(restoreFocus).toHaveBeenCalledExactlyOnceWith(ports);
    expect(document.activeElement).toBe(ports);
    ui.destroy();
  });

  it('filters direction and role independently, deduplicating self bindings without merging shared fan-out', () => {
    const { publisher, subscriber, edges, nodes } = scene();
    const source = publisher.ports[0]!;
    const alias = { ...source, id: 'alias', localKind: 'remote-action' } as const;
    const visible = { ...source, id: 'visible' };
    const below = { ...source, id: 'below' };
    const sink = { id: 'sink', label: 'sink', side: 'left', direction: 'in', localKind: 'local-action' } as const;
    publisher.ports = [source, alias, visible, below, sink];
    const footprint = publisher.footprint = new CardFootprint({ left: 0, right: 1 });
    footprint.append(publisher.ports);
    footprint.reveal(visible.id);
    const selfLoop = { ...edges[0]!, id: 'self', from: { nodeId: publisher.id, portId: alias.id }, to: { nodeId: publisher.id, portId: sink.id } };
    const next = { ...edges[1]!, id: 'next', from: { nodeId: publisher.id, portId: below.id }, to: { nodeId: subscriber.id, portId: subscriber.ports[1]!.id } };
    const wires = [...edges, selfLoop, next];
    expect(bindingChoices(publisher, wires, nodes, { side: 'right', direction: 'above', role: 'local' }).map(({ id }) => id)).toEqual(edges.map(({ id }) => id));
    expect(bindingChoices(publisher, wires, nodes, { side: 'right', direction: 'above', role: 'alias' }).map(({ id }) => id)).toEqual(['self']);
    expect(bindingChoices(publisher, wires, nodes, { side: 'right', direction: 'below' }).map(({ id }) => id)).toEqual(['next']);
    expect(bindingChoices(publisher, wires, nodes, { side: 'left', direction: 'below' })).toEqual([]);
    expect(bindingChoices(publisher, wires, nodes).filter(({ id }) => id === 'self')).toHaveLength(1);
  });

  it('restores the paged inspector after one-off binding choices and clears stale selection', () => {
    const { publisher, edges, nodes } = overflowScene();
    const host = document.createElement('div');
    const cardControl = document.createElement('button');
    document.body.append(cardControl, host);
    let traced: string | undefined;
    const selected = vi.fn((_context, { id }: { id: string }) => { traced = id; return true; });
    const restoreFocus = vi.fn((previous: HTMLElement | undefined) => previous?.focus());
    const ui = new BindingChooser(host, {
      read: ({ side }) => ({
        name: publisher.name, choices: bindingChoices(publisher, edges, nodes, side), ...(side ? { overflowPorts: 1 } : {}),
        overflowBySide: { left: 0, right: 1 }, canExpand: true, canCompact: false
      }), select: selected, isTraced: ({ id }) => id === traced, restoreFocus, resize: () => 'Not enough room to expand.'
    });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const button = (label: string) => [...dialog.querySelectorAll('button')].find(button => button.textContent === label)!;
    const key = (target: Element | null, key: string) => target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    cardControl.focus();
    ui.inspect({ nodeId: publisher.id });
    expect(document.activeElement).toBe(cardControl);
    ui.inspect({ nodeId: publisher.id }, true);
    expect(document.activeElement?.textContent).toBe('Connection details');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(BINDINGS_PER_PAGE);
    expect(dialog.querySelector('script')).toBeNull();
    button('Right overflow (+1)').click();
    expect(dialog.textContent).toContain('right overflow · 1 hidden port · 10 bindings');
    key(document.activeElement, 'PageDown');
    expect(dialog.textContent).toContain('Page 2 of 2');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(2);
    key(document.activeElement, 'ArrowDown');
    expect((document.activeElement as HTMLElement).dataset.bindingId).toBe('listen-9');
    // Commit a temporary choice while keeping the existing paged inspector.
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    key(document.activeElement, 'PageDown');
    key(document.activeElement, 'ArrowDown');
    (document.activeElement as HTMLButtonElement).click();
    expect(selected).toHaveBeenLastCalledWith({ nodeId: publisher.id, side: 'right' }, expect.objectContaining({ id: 'listen-9' }), true);
    expect(dialog.hidden).toBe(false);
    expect(document.activeElement?.getAttribute('data-binding-id')).toBe('listen-9');
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 9');
    expect(dialog.textContent).toContain('Owner: Subscriber');
    button('Fit all ports').click();
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('Not enough room to expand.');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    ui.dismiss();
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 9');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    (dialog.querySelector('[data-binding-id="listen-0"]') as HTMLButtonElement).click();
    expect(selected).toHaveBeenLastCalledWith({ nodeId: publisher.id, side: 'right' }, expect.objectContaining({ id: 'listen-0' }), true);
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')).toBeNull();
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias: Alias 0');
    expect(dialog.textContent).toContain('Page 2 of 2');
    key(document.activeElement, 'PageUp');
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 0');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    traced = undefined;
    ui.dismiss();
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')).toBeNull();
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toBe('');
    ui.dismiss();
    expect(selected).toHaveBeenCalledTimes(2);
    expect(restoreFocus).toHaveBeenCalledExactlyOnceWith(cardControl);
    expect(document.activeElement).toBe(cardControl);
    expect(dialog.hidden).toBe(true);
    ui.destroy();
  });

  it('drops the focus and highlight when reconciliation reuses a binding ID for a different endpoint', () => {
    const { publisher, edges, nodes } = scene();
    const edge = edges[0]!;
    let choices = bindingChoices(publisher, [edge], nodes);
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices, overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => true, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id }, true);
    host.querySelector<HTMLButtonElement>('[data-binding-id]')!.focus();
    ui.choose({ nodeId: publisher.id }, true);
    host.querySelector<HTMLButtonElement>('[data-binding-id]')!.click();
    const row = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    row.focus();
    expect(row.getAttribute('aria-pressed')).toBe('true');
    choices = bindingChoices(publisher, [{ ...edge, to: { ...edge.to, portId: 'replacement' } }], nodes);
    ui.refresh();
    expect(document.activeElement).toBe(host.querySelector('h2'));
    expect(host.querySelector('[data-binding-id]')?.getAttribute('aria-pressed')).toBe('false');
    ui.destroy();
    host.remove();
  });

  it('reconciles all overlap choices by identity, rejects stale rows, and releases preview before restoring a valid inspector', () => {
    const { publisher, edges, nodes } = scene();
    const [prior, ...candidates] = edges;
    const graph = new Map(edges.map(edge => [edge.id, edge]));
    const saved = { id: prior!.id, identity: bindingIdentity(prior!) };
    const overlap = new Map(candidates.map(edge => [edge.id, bindingIdentity(edge)]));
    const host = document.createElement('div');
    document.body.append(host);
    let preview: string[] | undefined;
    const select = vi.fn(() => true);
    const ui = new BindingChooser(host, {
      read({ overlap, binding }) {
        const selected = overlap ? [...overlap].flatMap(([id, identity]) => currentBinding(graph, id, identity) ?? [])
          : binding ? [currentBinding(graph, binding.id, binding.identity)!] : [...graph.values()];
        if (!selected.length) return;
        return { name: publisher.name, choices: bindingChoices(undefined, selected, nodes),
          overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false };
      },
      previewOverlap: choices => { preview = choices?.map(({ id }) => id); }, select,
      isTraced: ({ id, identity }) => {
        expect(preview).toBeUndefined();
        return !!currentBinding(graph, id, identity);
      },
      resize: () => '', restoreFocus: () => undefined
    });
    const context = { nodeId: publisher.id };
    const count = () => host.querySelector('#topology-binding-count')!.textContent;
    ui.inspect({ ...context, binding: saved });
    ui.choose({ ...context, overlap }, true);
    expect(preview).toEqual(candidates.map(({ id }) => id));
    expect(count()).toBe('overlapping wire targets · 9 bindings');
    expect(host.querySelectorAll('[data-binding-id]')).toHaveLength(8);

    const [retarget, removed, promoted] = candidates;
    const stale = host.querySelector<HTMLButtonElement>(`[data-binding-id="${retarget!.id}"]`)!;
    stale.focus();
    graph.set(retarget!.id, { ...retarget!, to: { ...retarget!.to, portId: 'different' } });
    graph.delete(removed!.id);
    graph.set(promoted!.id, { ...promoted!, historical: true });
    ui.refresh();
    expect(preview).toEqual(candidates.slice(2).map(({ id }) => id));
    expect(count()).toBe('overlapping wire targets · 7 bindings');
    expect(document.activeElement).toBe(host.querySelector('h2'));
    stale.click();
    expect(select).not.toHaveBeenCalled();

    ui.dismiss();
    expect(preview).toBeUndefined();
    expect(count()).toBe('Exact binding');
    ui.choose({ ...context, overlap }, true);
    graph.delete(saved.id);
    for (const candidate of candidates) graph.delete(candidate.id);
    graph.set('unrelated', { ...prior!, id: 'unrelated' });
    ui.refresh();
    expect(preview).toBeUndefined();
    expect(count()).toBe('ports and bindings · 1 binding');
    ui.destroy();
  });

  it('keeps an overlap choice open as exact owner inspection and restores the prior view on cancellation', () => {
    const { publisher, edges, nodes } = scene();
    const [prior, chosen] = edges;
    const saved = { id: prior!.id, identity: bindingIdentity(prior!) };
    const overlap = new Map([[chosen!.id, bindingIdentity(chosen!)]]);
    const graph = new Map(edges.map(edge => [edge.id, edge]));
    const host = document.createElement('div');
    document.body.append(host);
    let traced: { id: string; identity: string } | undefined = saved;
    let preview: readonly { id: string; identity: string }[] | undefined;
    const ui = new BindingChooser(host, {
      read({ nodeId, binding, overlap: activeOverlap }) {
        const wires = binding ? (currentBinding(graph, binding.id, binding.identity) ? [currentBinding(graph, binding.id, binding.identity)!] : [])
          : activeOverlap ? [...activeOverlap].flatMap(([id, identity]) => currentBinding(graph, id, identity) ?? [])
            : [...graph.values()];
        return { name: nodes.get(nodeId)?.name ?? 'Choose an exact binding', choices: bindingChoices(undefined, wires, nodes),
          overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false };
      },
      select: (_context, choice) => { traced = choice; return true; },
      isTraced: binding => binding.id === traced?.id && binding.identity === traced?.identity,
      previewOverlap: choices => { preview = choices; },
      resize: () => '', restoreFocus: () => undefined
    });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    ui.inspect({ nodeId: publisher.id, binding: saved });
    ui.choose({ nodeId: publisher.id, overlap }, true);
    ui.dismiss();
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('Exact binding');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias: Alias 0');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Owner: Subscriber');
    ui.choose({ nodeId: publisher.id, overlap }, true);
    [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Close')?.click();
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('Exact binding');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias: Alias 0');

    ui.choose({ nodeId: publisher.id, overlap }, true);
    (dialog.querySelector(`[data-binding-id="${chosen!.id}"]`) as HTMLButtonElement).click();
    expect(preview).toBeUndefined();
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('Exact binding');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('Subscriber');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Event delivery: Publisher, <script>now</script> to Subscriber, Alias 1, Owner');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(0);
    ui.destroy();
  });

  it('opens the exact selected binding after choosing page two from a twenty-wire bundle without a prior inspector', () => {
    const { publisher, subscriber, nodes } = scene();
    const wires: FixtureEdge[] = Array.from({ length: 20 }, (_, index) => ({
      id: `bundle-${index}`, ownerId: subscriber.id, bindingKind: 'event', bindingAlias: `Bundle alias ${index}`,
      from: { nodeId: publisher.id, portId: publisher.ports[0]!.id },
      to: { nodeId: subscriber.id, portId: subscriber.ports[index % subscriber.ports.length]!.id }
    }));
    const graph = new Map(wires.map(edge => [edge.id, edge]));
    const overlap = new Map(wires.map(edge => [edge.id, bindingIdentity(edge)]));
    const host = document.createElement('div');
    document.body.append(host);
    let traced: { id: string; identity: string } | undefined;
    const ui = new BindingChooser(host, {
      read({ binding, overlap: activeOverlap }) {
        const selected = binding ? [currentBinding(graph, binding.id, binding.identity)].filter((edge): edge is FixtureEdge => !!edge)
          : activeOverlap ? [...activeOverlap].flatMap(([id, identity]) => currentBinding(graph, id, identity) ?? []) : [];
        return { name: binding ? subscriber.name : 'Choose an exact binding', choices: bindingChoices(undefined, selected, nodes),
          overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false };
      },
      select: (_context, choice, temporary) => { expect(temporary).toBe(true); traced = choice; return true; },
      isTraced: binding => binding.id === traced?.id && binding.identity === traced?.identity,
      resize: () => '', restoreFocus: () => undefined
    });
    ui.choose({ nodeId: publisher.id, overlap }, true);
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('Page 1 of 3');
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Next page')?.click();
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('Page 2 of 3');
    const chosen = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    const chosenId = chosen.dataset.bindingId!;
    const chosenAlias = graph.get(chosenId)!.bindingAlias!;
    chosen.focus();
    chosen.click();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('Exact binding');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('Subscriber');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain(chosenAlias);
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Owner: Subscriber');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(0);
    expect(document.activeElement).toBe(dialog.querySelector('h2'));
    ui.destroy();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { BINDINGS_PER_PAGE, BindingChooser, bindingChoices, bindingIdentity, currentBinding, type ChooserActions } from '../src/experiments/konva-canvas/binding-chooser';
import { CardFootprint, createCardFootprint } from '../src/experiments/konva-canvas/card-footprint';
import { NODE_WIDTH, portPoint, type FixtureEdge, type FixtureNode, type FixturePort } from '../src/experiments/konva-canvas/fixture';
import { bindCanvasHints } from '../src/experiments/konva-canvas/canvas-controls';
import type { AddressDiagnostics, OwnerDiagnostics, TopologyDiagnostics, WiringSample } from '../src/experiments/konva-canvas/topology-diagnostics';
import { addressReasonLabel, addressStateLabel, bindingRuntimeSummary } from '../src/experiments/konva-canvas/topology-presentation';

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

function control(host: HTMLElement, name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find(button => !button.closest('[hidden]') && (button.getAttribute('aria-label') ?? button.textContent) === name);
  if (!button) throw new Error(`No visible control: ${name}`);
  return button;
}

function key(target: Element | null, key: string): void {
  target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function inspector(fixture = scene(), options: Partial<ChooserActions> = {}) {
  const { nodes, edges } = fixture;
  const graph = new Map(edges.map(edge => [edge.id, edge]));
  const host = document.createElement('div');
  const canvas = document.createElement('div');
  canvas.tabIndex = 0;
  document.body.append(canvas, host);
  const dialog = () => host.querySelector<HTMLElement>('#topology-binding-chooser')!;
  const body = () => host.querySelector<HTMLElement>('.canvas-binding-body')!;
  const button = (name: string) => control(host, name);
  const row = (id: string) => host.querySelector<HTMLButtonElement>(`[data-binding-id="${id}"]`)!;
  const title = () => host.querySelector('h2')?.textContent;
  const subject = () => host.querySelector('.canvas-binding-node-name')?.textContent;
  const camera = { x: 1, y: 2, scale: 0.8 };
  let trace: { id: string; identity: string } | undefined;
  const select = vi.fn<ChooserActions['select']>((_context, choice) => { trace = choice; return true; });
  const navigate = vi.fn<NonNullable<ChooserActions['navigate']>>(() => { camera.x += 10; return true; });
  const inspectionChanged = vi.fn<NonNullable<ChooserActions['inspectionChanged']>>((context, _userAction, clearTrace?: boolean) => {
    if (clearTrace || !context) trace = undefined;
    else if (context.binding) trace = context.binding;
  });
  const restoreCamera = vi.fn<NonNullable<ChooserActions['restoreCamera']>>(saved => { Object.assign(camera, saved); });
  const ui = new BindingChooser(host, {
    read(context) {
      const { nodeId, binding, overlap, side } = context;
      const node = nodes.get(nodeId);
      if (!node) return;
      const exact = binding && currentBinding(graph, binding.id, binding.identity);
      if (binding && (!exact || !nodes.has(exact.from.nodeId) || !nodes.has(exact.to.nodeId))) return;
      const wires = exact ? [exact] : overlap ? [...overlap].flatMap(([id, identity]) => currentBinding(graph, id, identity) ?? []) : graph.values();
      return {
        name: node.name, choices: bindingChoices(exact || overlap ? undefined : node, wires, nodes, context),
        ...(side ? { overflowPorts: node.footprint?.overflowCount(side) ?? 0, overflowDirections: { above: 1, below: 0 }, overflowRoles: { alias: 0, local: 1 } } : {}),
        overflowBySide: { left: node.footprint?.overflowCount('left') ?? 0, right: node.footprint?.overflowCount('right') ?? 0 },
        canExpand: false, canCompact: false
      };
    },
    select, navigate, camera: () => camera, restoreCamera, inspectionChanged,
    bindingUnavailable: ({ id }) => graph.has(id) ? 'Binding reassigned.' : 'Binding removed.',
    isTraced: ({ id, identity }) => !!currentBinding(graph, id, identity) && trace?.id === id && trace.identity === identity,
    resize: () => '', restoreFocus: previous => (previous ?? canvas).focus(), ...options
  });
  canvas.focus();
  return { ...fixture, graph, host, canvas, dialog, body, row, title, subject, button, camera, select, navigate, inspectionChanged, restoreCamera, trace: () => trace, ui };
}

afterEach(() => document.body.replaceChildren());

describe('Konva overflow binding chooser', () => {
  it('stops exact-detail age ticks while suspended and refreshes immediately on resume', () => {
    vi.useFakeTimers();
    const startInterval = vi.spyOn(globalThis, 'setInterval');
    let chooser: BindingChooser | undefined;
    try {
      const fixture = scene();
      const sample: WiringSample = { kind: 'event', alias: 'Alias 0', targetKey: 'Publisher', endpoint: 'InnerEvent',
        state: 'Empty', status: 'transitional', reason: 'Still resolving', fault: false, checkedAt: Date.now() };
      const readSample = vi.fn(() => sample);
      const { ui, host, subscriber, edges, button } = inspector(fixture, { sample: readSample });
      chooser = ui;
      ui.inspect({ nodeId: subscriber.id, binding: { id: edges[0]!.id, identity: bindingIdentity(edges[0]!) } });
      const wiring = host.querySelector<HTMLElement>('.canvas-binding-wiring-status')!;
      expect(wiring.textContent).toContain('Last reported runtime state: Empty. Reason: Still resolving.');
      expect(wiring.textContent).toContain('Sample checked 0s ago.');
      vi.advanceTimersByTime(6500);
      expect(wiring.textContent).toContain('Sample checked 6s ago.');
      ui.setSuspended(true);
      expect(ui.open).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      readSample.mockClear();
      vi.advanceTimersByTime(10_000);
      expect(readSample).not.toHaveBeenCalled();
      expect(wiring.textContent).toContain('Sample checked 6s ago.');
      ui.setSuspended(false);
      expect(wiring.textContent).toContain('Sample checked 16s ago.');
      ui.setSuspended(false);
      expect(startInterval).toHaveBeenCalledTimes(2); // Initial detail timer and one restarted timer.
      const resumedIntervals = startInterval.mock.calls.length;
      vi.advanceTimersByTime(1_000);
      expect(wiring.textContent).toContain('Sample checked 17s ago.');
      ui.setSuspended(false);
      expect(startInterval).toHaveBeenCalledTimes(resumedIntervals);
      const stopInterval = vi.spyOn(globalThis, 'clearInterval');
      try {
        button('Bindings').click();
        expect(wiring.closest('[hidden]')).not.toBeNull();
        expect(stopInterval).toHaveBeenCalledTimes(1);
      } finally { stopInterval.mockRestore(); }
    } finally { chooser?.destroy(); startInterval.mockRestore(); vi.useRealTimers(); }
  });

  it('labels disabled runtime checks as unconfirmed, not as an unconfirmed assignment', () => {
    const fixture = scene();
    const { ui, host, subscriber, edges } = inspector(fixture, { healthChecksEnabled: () => false });
    ui.inspect({ nodeId: subscriber.id, binding: { id: edges[0]!.id, identity: bindingIdentity(edges[0]!) } });
    const wiring = host.querySelector<HTMLElement>('.canvas-binding-wiring-status')!;
    expect(wiring.dataset.state).toBe('disabled');
    expect(wiring.textContent).toContain('Runtime wiring checks are disabled');
    expect(wiring.textContent).toContain('Current runtime state is unconfirmed');
    ui.destroy();
  });

  it('shows expandable text-only address evidence and distinguishes host response from readable bindings', () => {
    const fixture = scene();
    const address: AddressDiagnostics = {
      state: 'selected', reason: 'only-complete', selected: 'https://node.example:7443/nodes/Subscriber', checkedAt: Date.now() - 5_000,
      alternatives: [
        { address: 'https://node.example:7443/nodes/Subscriber', host: 'reachable', source: 'probe', configuration: 'complete' },
        { address: 'https://alt.example/nodes/Subscriber', host: 'reachable', source: 'probe', configuration: 'unreadable' },
        { address: 'https://quiet.example/nodes/Subscriber', host: 'unreachable', source: 'probe', configuration: 'unattempted' }
      ]
    };
    const owner: OwnerDiagnostics = { name: 'Subscriber', address, eligible: 0, samples: [] };
    const diagnostics: TopologyDiagnostics = { owners: new Map([['Subscriber', owner]]), background: false, scanning: false,
      lastInventory: undefined, lastPass: undefined, complete: true, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const { ui, host, subscriber, publisher } = inspector(fixture, { diagnostics: () => diagnostics });
    ui.inspect({ nodeId: subscriber.id }, true);
    control(host, 'Node menu').click();
    const collapse = host.querySelector<HTMLElement>('nodel-collapse.canvas-binding-address')!;
    expect(collapse.hidden).toBe(false);
    expect(collapse.getAttribute('label')).toBe('Address diagnostics');
    collapse.querySelector<HTMLElement>('summary')?.click();
    expect(collapse.querySelector('details')?.open).toBe(true);
    expect(collapse.textContent).toContain(addressStateLabel(address.state));
    expect(collapse.textContent).toContain(addressReasonLabel(address.reason));
    expect(collapse.textContent).toContain('host responded · configuration unreadable');
    expect(collapse.textContent).toContain('host check unsuccessful · not checked');
    expect(collapse.textContent).not.toContain('host did not respond');
    expect(collapse.textContent).toContain('Cross-origin topology reads require readable, redirect-safe responses');
    expect(collapse.querySelector('a')).toBeNull();
    expect(collapse.querySelector('script')).toBeNull();
    expect(collapse.textContent).not.toContain('CORS failure');

    ui.inspect({ nodeId: publisher.id }, true);
    control(host, 'Node menu').click();
    expect(host.querySelector('.canvas-binding-diagnostics-label')?.textContent).toBe('Presence unconfirmed');
    expect(host.querySelector('.canvas-binding-details')?.textContent).toContain('No owner check recorded yet');
    expect(collapse.hidden).toBe(true);
    expect(collapse.textContent).not.toContain('node.example');

    ui.inspect({ nodeId: subscriber.id }, true);
    expect(collapse.hidden).toBe(false);
    expect(collapse.textContent).toContain(address.selected);
    ui.destroy();
  });

  it('shows owner retry/presence status and refreshes diagnostics in place without disturbing focus or inspection', () => {
    const fixture = scene();
    const refresh = vi.fn();
    const owner: OwnerDiagnostics = { name: 'Subscriber', presence: 'lost', lastConfirmedAt: Date.now() - 120_000,
      lastAttempt: Date.now() - 10_000, lastRead: Date.now() - 10_000, unavailable: true, eligible: 1, samples: [] };
    const diagnostics: TopologyDiagnostics = { owners: new Map([['Subscriber', owner]]), background: true, scanning: false,
      lastInventory: undefined, lastPass: undefined, complete: true, refresh, inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    let sample: WiringSample | undefined;
    const { ui, host, subscriber, inspectionChanged } = inspector(fixture, {
      diagnostics: () => diagnostics, sample: () => sample
    });
    ui.inspect({ nodeId: subscriber.id }, true);
    const row = host.querySelector<HTMLButtonElement>('[data-binding-id="listen-0"]')!;
    row.focus();
    ui.refreshDiagnostics(new Set(['Subscriber']));
    expect(document.activeElement).toBe(row);
    expect(host.querySelector('[data-binding-id="listen-0"]')).toBe(row);
    expect(inspectionChanged).toHaveBeenCalledTimes(1);

    control(host, 'Node menu').click();
    expect(host.querySelector('.canvas-binding-diagnostics-label')?.textContent).toBe('Inspection unavailable');
    expect(host.querySelector('.canvas-binding-diagnostics-status')?.textContent).not.toContain('Last attempt');
    const details = host.querySelector<HTMLElement>('nodel-collapse.canvas-binding-details')!;
    expect(details.getAttribute('label')).toBe('Details');
    expect(details.textContent).toContain('Inspection unavailable. Last attempt');
    control(host, 'Refresh bindings').click();
    expect(refresh).toHaveBeenCalledExactlyOnceWith('Subscriber');

    sample = { kind: 'event', alias: 'Alias 0', targetKey: 'Publisher', endpoint: 'InnerEvent', state: 'MissingEventPoint', status: 'fault',
      reason: 'Missing event endpoint', fault: true, checkedAt: Date.now() - 5_000 };
    ui.refreshDiagnostics(new Set(['Subscriber']));
    expect(row.getAttribute('data-fault')).toBe('true');
    expect(row.getAttribute('aria-description')).toContain('Missing event endpoint');
    row.click();
    expect(host.querySelector('.canvas-binding-wiring-status')?.textContent).toContain(bindingRuntimeSummary(sample, '5s ago'));
    expect(host.querySelector('.canvas-binding-wiring-status')?.textContent).toContain('Binding fault: Missing event endpoint.');
    expect(host.querySelector('.canvas-binding-wiring-status')?.textContent).toContain('Sample checked 5s ago.');
    expect(host.querySelector('.canvas-binding-wiring-status')?.textContent).toContain('not action execution or event delivery');
    expect(host.querySelector('.canvas-binding-wiring-status')?.getAttribute('role')).toBe('status');
    control(host, 'Recheck binding').click();
    expect(refresh).toHaveBeenLastCalledWith('Subscriber');

    sample = { ...sample, state: 'Wired', status: 'wired', reason: '', fault: false };
    const focus = document.activeElement;
    ui.refreshDiagnostics(new Set(['Subscriber']));
    expect(document.activeElement).toBe(focus);
    expect(host.querySelector('.canvas-binding-wiring-status')?.textContent).toContain('Last reported runtime state: Wired.');
    expect(host.querySelector('.canvas-binding-wiring-status')?.getAttribute('data-fault')).toBe('false');
    expect(inspectionChanged).toHaveBeenCalledTimes(2); // The explicit row selection only.
    ui.destroy();
  });

  it('shows saved-map removal separately with one accessible local-time stamp and short policy detail', () => {
    const fixture = scene();
    const at = new Date(2026, 11, 20, 7, 10).getTime();
    let lastSeenAt = at;
    const forget = vi.fn();
    const owner: OwnerDiagnostics = { name: fixture.subscriber.name, presence: 'missing', lastConfirmedAt: at - 120_000,
      lastRead: at - 1_000, eligible: 0, samples: [] };
    const diagnostics: TopologyDiagnostics = { owners: new Map([[fixture.subscriber.id, owner]]), background: false, scanning: false,
      lastInventory: at, lastPass: at, complete: false, refresh: vi.fn(), inspect: vi.fn(), setBackground: vi.fn(), subscribe: () => () => undefined };
    const { ui, host, subscriber } = inspector(fixture, {
      read: (context, temporary) => {
        const node = fixture.nodes.get(context.nodeId);
        if (!node) return;
        return { name: node.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false,
          ...(context.nodeId === subscriber.id && !temporary ? { savedMap: { canRemove: true, detail: 'Unconfirmed; may return if rediscovered.',
            label: 'Unconfirmed', lastSeenAt, scope: 'HTTP advertisements only and inspectable configured bindings' } } : {}) };
      }, diagnostics: () => diagnostics, forget
    });
    ui.inspect({ nodeId: subscriber.id });
    control(host, 'Node menu').click();
    expect(host.querySelector('.canvas-binding-saved-section time')).toBeNull();
    const time = host.querySelector<HTMLTimeElement>('.canvas-binding-diagnostics-status time')!;
    expect(time.textContent).toMatch(/^Last seen /);
    expect(time.dateTime).toBe(new Date(at).toISOString());
    expect(host.querySelector('.canvas-binding-diagnostics-label')?.textContent).toBe('Unconfirmed');
    expect(host.querySelector('.canvas-binding-diagnostics-status')?.textContent).not.toContain('Last confirmed');
    expect(host.querySelector('.canvas-binding-saved-section')?.textContent).toContain('may return if rediscovered');
    expect(host.querySelector('.canvas-binding-details')?.textContent).toContain('Node status: Not seen on last check.');
    expect(host.querySelector('.canvas-binding-details')?.textContent).toContain('Last confirmed');
    expect(host.querySelector('.canvas-binding-details')?.textContent).toContain('Scan scope: HTTP advertisements only');
    lastSeenAt = Number.MAX_SAFE_INTEGER;
    expect(() => ui.refresh()).not.toThrow();
    expect(host.querySelector('.canvas-binding-diagnostics-status time')?.textContent).toBe('Last seen time unavailable');
    control(host, 'Remove from saved map').click();
    expect(forget).toHaveBeenCalledOnce();
    ui.destroy();
  });

  it('keeps More open while a remembered confirmation is active outside the chooser', () => {
    const fixture = scene();
    const { ui, host, subscriber } = inspector(fixture, { read: context => {
      const node = fixture.nodes.get(context.nodeId);
      return node && { name: node.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false,
        savedMap: { canRemove: true, detail: 'Saved in this browser.' } };
    } });
    ui.inspect({ nodeId: subscriber.id });
    control(host, 'Node menu').click();
    const confirmation = document.createElement('div');
    confirmation.dataset.rememberedConfirmation = '';
    document.body.append(confirmation);
    confirmation.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(host.querySelector<HTMLElement>('.canvas-binding-node-menu')?.hidden).toBe(false);
    expect(control(host, 'Node menu').getAttribute('aria-expanded')).toBe('true');
    ui.destroy();
  });

  it.each(['390x600', '320x480'])('reveals the Card size trigger on Escape at compact viewport %s', viewport => {
    const fixture = scene();
    const { ui, host, subscriber } = inspector(fixture, { read: context => {
      const node = fixture.nodes.get(context.nodeId);
      return node && { name: node.name, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: true, canCompact: false };
    } });
    ui.inspect({ nodeId: subscriber.id });
    control(host, 'Node menu').click();
    control(host, 'Card size').click();
    const trigger = control(host, 'Card size');
    const reveal = vi.fn();
    Object.defineProperty(trigger, 'scrollIntoView', { configurable: true, value: reveal });
    const sizeOption = control(host, 'Fit all ports');
    sizeOption.focus();
    expect(document.activeElement).toBe(sizeOption);
    key(sizeOption, 'Escape');
    expect(document.activeElement).toBe(trigger);
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(viewport).toMatch(/^(390x600|320x480)$/);
    ui.destroy();
  });

  it('shows the full host beside the inspected identity and keeps the host details touch-readable', async () => {
    const fixture = scene();
    const image = document.createElement('img');
    image.src = 'data:image/svg+xml,test-host';
    const loadHostImage = vi.fn(async () => image);
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: fixture.publisher.name, iconHost: 'nodel.example:7443', hostDescription: 'Advertised host: nodel.example:7443.',
        choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => '', loadHostImage
    });
    ui.inspect({ nodeId: fixture.publisher.id });
    const icon = host.querySelector<HTMLImageElement>('.canvas-binding-host-image')!;
    const detail = host.querySelector<HTMLElement>('.canvas-binding-host-detail')!;
    expect(loadHostImage).toHaveBeenCalledWith('nodel.example:7443');
    expect(icon.hidden).toBe(true);
    expect(icon.hasAttribute('src')).toBe(false);
    expect(detail.textContent).toContain('Advertised host: nodel.example:7443.');
    expect(detail.textContent).toContain('Host: nodel.example:7443.');
    expect(detail.hidden).toBe(false);
    await Promise.resolve();
    expect(icon.hidden).toBe(false);
    expect(icon.title).toBe('Host nodel.example:7443');
    ui.destroy();
  });

  it('ignores out-of-order host image decodes and permits retry after a failed decode', async () => {
    const fixture = scene();
    const pending: Array<{ host: string; resolve: (image: HTMLImageElement) => void; reject: (reason: Error) => void }> = [];
    let iconHost = 'first.example';
    const host = document.createElement('div');
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: fixture.publisher.name, iconHost, choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      loadHostImage: hostName => new Promise((resolve, reject) => pending.push({ host: hostName, resolve, reject })),
      select: () => true, isTraced: () => false, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: fixture.publisher.id });
    iconHost = 'second.example';
    ui.refresh();
    const icon = host.querySelector<HTMLImageElement>('.canvas-binding-host-image')!;
    expect(icon.hidden).toBe(true);
    expect(pending.map(item => item.host)).toEqual(['first.example', 'second.example']);
    const second = document.createElement('img');
    second.src = 'data:image/svg+xml,second';
    pending[1]!.resolve(second);
    await Promise.resolve();
    expect(icon.hidden).toBe(false);
    expect(icon.src).toContain('second');
    const first = document.createElement('img');
    first.src = 'data:image/svg+xml,first';
    pending[0]!.resolve(first);
    await Promise.resolve();
    expect(icon.src).toContain('second');

    iconHost = 'retry.example';
    ui.refresh();
    expect(icon.hidden).toBe(true);
    expect(icon.hasAttribute('src')).toBe(false);
    pending[2]!.reject(new Error('decode failed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(icon.hidden).toBe(true);
    ui.refresh();
    expect(pending.map(item => item.host)).toEqual(['first.example', 'second.example', 'retry.example', 'retry.example']);
    expect(icon.hidden).toBe(true);
    ui.destroy();
  });

  it('clears the host on close and ignores earlier decodes even after reopening the same host', async () => {
    const pending: Array<(image: HTMLImageElement) => void> = [];
    const { ui, host, publisher } = inspector(scene(), {
      read: () => ({ name: 'Publisher', iconHost: 'peer.example', choices: [], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      loadHostImage: () => new Promise(resolve => pending.push(resolve))
    });
    const context = { nodeId: publisher.id };
    const icon = host.querySelector<HTMLImageElement>('.canvas-binding-host-image')!;
    const image = document.createElement('img');
    image.src = 'data:image/svg+xml,peer';
    ui.inspect(context);
    ui.close();
    pending[0]!(image);
    await Promise.resolve();
    expect(icon.hidden).toBe(true);
    expect(icon.hasAttribute('src')).toBe(false);
    expect(icon.dataset.host).toBeUndefined();

    ui.inspect(context);
    ui.close();
    ui.inspect(context);
    expect(pending).toHaveLength(3);
    pending[1]!(image);
    await Promise.resolve();
    expect(icon.hidden).toBe(true);
    expect(icon.hasAttribute('src')).toBe(false);
    pending[2]!(image);
    await Promise.resolve();
    expect(icon.hidden).toBe(false);
    expect(icon.src).toBe(image.src);
    ui.close();
    expect(icon.hidden).toBe(true);
    expect(icon.hasAttribute('src')).toBe(false);
    expect(icon.dataset.host).toBeUndefined();
    ui.destroy();
  });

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
    control(host, 'Go to source').click();
    control(host, 'Go to destination').click();
    control(host, 'Hide connection').click();
    expect([source, destination, toggle].every(action => action.mock.calls.length === 1)).toBe(true);
    expect(host.querySelector('[class*="representation"]')).toBeNull();
    ui.destroy();
  });

  it('keeps direct-style and visibility controls but removes legacy routing controls from the page', () => {
    const page = readFileSync('src/experiments/konva-canvas/topology-shell.html', 'utf8');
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
    control(host, 'Node menu').click();
    control(host, 'Card size').click();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Custom physical port rows"]')!;
    expect(input.value).toBe('24');
    input.value = '25';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(resizeFootprint).toHaveBeenCalledWith({ nodeId: publisher.id }, { mode: 'custom', rows: 25 });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Custom sizing saved.');
    ui.destroy();
  });

  it('keeps the Custom numeric label visually hidden in exact-binding details', () => {
    const { publisher, edges, nodes } = scene();
    const host = document.createElement('div');
    const style = document.createElement('style');
    style.textContent = readFileSync('src/experiments/konva-canvas/binding-chooser.css', 'utf8');
    document.head.append(style);
    document.body.append(host);
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices: bindingChoices(publisher, edges.slice(0, 1), nodes), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false,
        footprintMode: 'custom', footprintRows: 24 }),
      select: () => true, isTraced: () => true, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id, binding: { id: edges[0]!.id, identity: bindingIdentity(edges[0]!) } });
    expect(host.querySelector('h2')?.textContent).toBe('Binding details');
    const label = host.querySelector<HTMLLabelElement>('label')!;
    expect(label.closest('[hidden]')).not.toBeNull();
    expect(getComputedStyle(label.closest('[hidden]')!).display).toBe('none');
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
    control(host, 'Node menu').click();
    control(host, 'Card size').click();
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
    expect(dialog.querySelector('h2')?.textContent).toBe('Bindings');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('A very long <b>Publisher</b> node');
    expect(dialog.querySelector('.canvas-binding-node-name')?.getAttribute('aria-label')).toBe('A very long <b>Publisher</b> node');
    expect(dialog.querySelector('.canvas-binding-node-name')?.getAttribute('title')).toBe('A very long <b>Publisher</b> node');
    const labelledBy = dialog.getAttribute('aria-labelledby')!.split(/\s+/);
    expect(labelledBy).toContain('topology-binding-heading');
    expect(labelledBy).toContain('topology-binding-node-name');
    expect(labelledBy.map(id => dialog.querySelector(`#${id}`)?.textContent).join(' ')).toBe('Bindings A very long <b>Publisher</b> node');
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('1 binding');
    expect(button.getAttribute('aria-label')).toBe('Event delivery: Publisher, <script>now</script> to Subscriber, Alias 0, Owner');
    expect(dialog.querySelector('ul[role="list"]')).not.toBeNull();
    expect(dialog.querySelector('ol')).toBeNull();
    expect(button.querySelector('.canvas-binding-kind-event svg')).not.toBeNull();
    expect(button.textContent).toBe('Alias 0→ Subscriber');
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

  it('renders self-loop ownership only on the remote alias endpoint', () => {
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
    ui.inspect({ nodeId: node.id, binding: { id: edge.id, identity: bindingIdentity(edge) } });
    const endpoints = host.querySelectorAll('.canvas-binding-endpoint');
    expect(endpoints[0]?.textContent).toContain('Loop alias · Owner');
    expect(endpoints[1]?.textContent).toContain('Loop endpoint');
    expect(endpoints[1]?.textContent).not.toContain('· Owner');
    ui.destroy();
  });

  it('shows the subscriber alias and publisher endpoint in a self-event row', () => {
    const fixture = scene();
    const { subscriber, edges } = fixture;
    const published = { id: 'inner', label: 'InnerEvent', direction: 'out', side: 'right', localKind: 'local-event' } as const;
    subscriber.ports = [...subscriber.ports, published];
    const edge = { ...edges[0]!, bindingAlias: 'SelfSub', from: { nodeId: subscriber.id, portId: published.id } };
    edges.splice(0, edges.length, edge);
    const { ui, row } = inspector(fixture);
    ui.inspect({ nodeId: subscriber.id });
    expect(row(edge.id).querySelector('.canvas-binding-row-title')?.textContent).toBe('SelfSub');
    expect(row(edge.id).querySelector('.canvas-binding-row-peer')?.textContent).toBe('↻ InnerEvent');
    expect(row(edge.id).getAttribute('aria-label')).toBe('Event delivery: Subscriber, InnerEvent to Subscriber, SelfSub, Owner');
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
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('9–11 of 11');
    expect((document.activeElement as HTMLElement).dataset.bindingId).toBe('listen-7');

    control(dialog, 'Previous page').click();
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('1–8 of 11');
    expect((document.activeElement as HTMLElement).dataset.bindingId).not.toBe('listen-7');
    ui.destroy();
  });

  it('changes pages without forcing row hints, while preserving hover and deliberate keyboard focus hints', () => {
    const { ui, publisher, host, row, button, title } = inspector();
    const unbindHints = bindCanvasHints(host);
    try {
      ui.inspect({ nodeId: publisher.id }, true);
      expect(document.activeElement).toBe(host.querySelector('h2'));
      expect(host.querySelector('[role="tooltip"]')).toBeNull();

      button('Next page').click();
      expect(title()).toBe('Bindings');
      expect(host.querySelector('#topology-binding-page')?.textContent).toBe('9–10 of 10');
      expect(document.activeElement).toBe(host.querySelector('h2'));
    expect(host.querySelector('[role="tooltip"]')).toBeNull();

    const first = row('listen-8');
    first.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Alias 8');
    first.dispatchEvent(new Event('pointerout', { bubbles: true }));
    expect(host.querySelector('[role="tooltip"]')).toBeNull();

    key(document.activeElement, 'ArrowDown');
    expect(document.activeElement).toBe(first);
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Alias 8');
    } finally {
      unbindHints();
      ui.destroy();
    }
  });

  it('keeps the pressed row, its hit target and focus through evidence promotion, then activates the current choice', () => {
    const fixture = scene();
    const first = { ...fixture.edges[0]!, bindingAlias: 'Power', historical: true };
    const sameName = { ...fixture.edges[1]!, bindingAlias: 'Power' };
    fixture.edges.splice(0, fixture.edges.length, first, sameName);
    const { ui, subscriber, row, host, graph, select, title } = inspector(fixture);
    ui.inspect({ nodeId: subscriber.id }, true);
    const button = row(first.id);
    const neighbor = row(sameName.id);
    const hit = button.querySelector('.canvas-binding-row-title')!;
    const order = () => [...host.querySelectorAll('[data-binding-id]')].map(row => row.getAttribute('data-binding-id'));
    expect(order()).toEqual([first.id, sameName.id]);
    expect(button.getAttribute('aria-label')).toContain('Last-known, unconfirmed');
    hit.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    button.focus();
    graph.set(first.id, { ...first, historical: false });
    ui.refresh();
    expect(order()).toEqual([first.id, sameName.id]);
    expect(row(first.id)).toBe(button);
    expect(row(sameName.id)).toBe(neighbor);
    expect(button.querySelector('.canvas-binding-row-title')).toBe(hit);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-label')).not.toContain('Last-known, unconfirmed');
    expect(button.textContent).not.toContain('Last-known, unconfirmed');
    hit.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(select).toHaveBeenCalledExactlyOnceWith({ nodeId: subscriber.id }, expect.objectContaining({ id: first.id, identity: bindingIdentity(first) }), false);
    expect(select.mock.calls[0]?.[1].historical).toBeUndefined();
    expect(title()).toBe('Binding details');
    ui.destroy();
  });

  it('places one accessible Follow target on the peer endpoint and shows only historical evidence', () => {
    const { ui, subscriber, host, button } = inspector();
    ui.inspect({ nodeId: subscriber.id }, true);
    const edge = host.querySelector<HTMLButtonElement>('[data-binding-id="listen-0"]')!;
    edge.click();
    const follow = button('Follow Publisher');
    const from = host.querySelectorAll('.canvas-binding-endpoint')[0]!;
    const to = host.querySelectorAll('.canvas-binding-endpoint')[1]!;
    expect(follow.parentElement).toBe(from);
    expect(follow.querySelector('svg')).not.toBeNull();
    expect(follow.dataset.hint).toBe('Follow Publisher');
    expect(follow.classList.contains('nodel-button-primary')).toBe(false);
    expect(from.querySelector('[aria-label^="Locate source"]')?.closest('[hidden]')).not.toBeNull();
    expect(from.querySelectorAll('button:not([hidden])')).toHaveLength(1);
    expect(to.querySelector('[aria-label^="Locate destination"]')?.closest('[hidden]')).not.toBeNull();
    const targets = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Follow "], button[aria-label^="Locate "]')]
      .filter(target => !target.closest('[hidden]'));
    expect(targets()).toEqual([follow]);
    const fromNodeName = from.querySelector('.canvas-binding-endpoint-node-name')!;
    const fromDescription = from.querySelector<HTMLElement>('.canvas-binding-endpoint-description')!;
    expect(fromNodeName.textContent).toBe('Publisher');
    expect(fromDescription.textContent).toBe('<script>now</script>');
    expect(from.querySelector('.canvas-binding-names')?.getAttribute('data-hint')).toBe('Publisher / <script>now</script>');
    expect(fromDescription.dataset.hint).toBe('Publisher / <script>now</script>');
    expect(host.querySelector('.canvas-binding-evidence')?.hasAttribute('hidden')).toBe(true);

    follow.click();
    expect(host.querySelector('.canvas-binding-node-name')?.textContent).toBe('Publisher');
    expect(targets()).toHaveLength(1);
    expect(targets()[0]?.getAttribute('aria-label')).toBe('Follow Subscriber');

    const historicalFixture = scene();
    const historical = { ...historicalFixture.edges[0]!, historical: true };
    historicalFixture.edges[0] = historical;
    // Historical wording remains available only when the selected binding is historical.
    const evidenceChooser = inspector(historicalFixture);
    evidenceChooser.ui.inspect({ nodeId: evidenceChooser.subscriber.id, binding: { id: historical.id, identity: bindingIdentity(historical) } });
    expect(evidenceChooser.host.querySelector('.canvas-binding-evidence')?.textContent).toBe('Last-known, unconfirmed');
    ui.destroy();
    evidenceChooser.ui.destroy();
  });

  it('renders safe native node navigation anchors and refreshes destinations without resetting inspector state', () => {
    const { ui, subscriber, host, button, graph } = inspector(scene(), {
      nodeDestination: nodeId => nodeId === 'Subscriber'
        ? { href: '/node-ui/subscriber', fallback: false }
        : { href: `/network?search=${encodeURIComponent(nodeId)}`, fallback: true }
    });
    ui.inspect({ nodeId: subscriber.id }, true);
    const header = host.querySelector<HTMLAnchorElement>('.canvas-binding-headings a')!;
    expect(header.tagName).toBe('A');
    expect(header.href).toBe(new URL('/node-ui/subscriber', document.baseURI).href);
    expect(header.target).toBe('_blank');
    expect(header.rel).toBe('noopener noreferrer');
    expect(header.getAttribute('aria-label')).toBe('Open Subscriber in new tab');
    expect(header.dataset.hint).toBe('Open Subscriber in new tab');
    expect(header.querySelector('svg')?.getAttribute('data-icon')).toBe('arrow-up-right-from-square');

    host.querySelector<HTMLButtonElement>('[data-binding-id="listen-0"]')!.click();
    const endpoints = [...host.querySelectorAll<HTMLAnchorElement>('.canvas-binding-endpoint a')]
      .filter(anchor => !anchor.hidden);
    expect(endpoints).toHaveLength(2);
    expect(endpoints.map(anchor => anchor.getAttribute('aria-label'))).toEqual([
      'Find Publisher in Network', 'Open Subscriber in new tab'
    ]);
    expect(endpoints[0]?.querySelector('svg')?.getAttribute('data-icon')).toBe('magnifying-glass');
    expect(host.querySelectorAll('.canvas-binding-endpoint button[aria-label^="Follow "]')).toHaveLength(1);

    button('Bindings').click();
    button('Filter').click();
    const search = host.querySelector<HTMLInputElement>('[aria-label="Filter bindings"]')!;
    search.value = 'Alias';
    search.dispatchEvent(new Event('input'));
    const row = host.querySelector('[data-binding-id="listen-0"]');
    const reads = vi.spyOn(ui as unknown as { refresh: () => void }, 'refresh');
    ui.refreshNavigation();
    expect(host.querySelector('[data-binding-id="listen-0"]')).toBe(row);
    expect(search.value).toBe('Alias');
    expect(reads).not.toHaveBeenCalled();
    ui.destroy();
    expect(graph.has('listen-0')).toBe(true);
  });

  it('omits duplicate self-link endpoint navigation and rejects a held link after evidence or identity changes', () => {
    const node = card('Self', [
      { id: 'remote', label: 'Remote', direction: 'out', side: 'right', localKind: 'remote-action' },
      { id: 'local', label: 'Local', direction: 'in', side: 'left', localKind: 'local-action' }
    ]);
    const edge: FixtureEdge = { id: 'self', ownerId: node.id, bindingKind: 'action', bindingAlias: 'Alias',
      from: { nodeId: node.id, portId: 'remote' }, to: { nodeId: node.id, portId: 'local' } };
    const fixture = { publisher: node, subscriber: node, edges: [edge], nodes: new Map([[node.id, node]]) };
    let href = '/node-ui/self';
    let available = true;
    const { ui, host, graph } = inspector(fixture, { nodeDestination: () => available ? { href, fallback: false } : undefined });
    ui.inspect({ nodeId: node.id, binding: { id: edge.id, identity: bindingIdentity(edge) } });
    const anchors = [...host.querySelectorAll<HTMLAnchorElement>('.canvas-binding-endpoint a')].filter(anchor => !anchor.hidden);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('aria-label')).toBe('Open Self in new tab');

    const header = host.querySelector<HTMLAnchorElement>('.canvas-binding-headings a')!;
    header.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    href = '/node-ui/revoked';
    ui.refreshNavigation();
    const stale = new MouseEvent('click', { bubbles: true, cancelable: true });
    header.dispatchEvent(stale);
    expect(stale.defaultPrevented).toBe(true);

    href = '/node-ui/self';
    ui.refreshNavigation();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      header.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier });
      header.dispatchEvent(modified);
      expect(modified.defaultPrevented).toBe(false);
    }

    header.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    available = false; // Current evidence is revoked between press and middle activation.
    ui.refreshNavigation();
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    header.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);

    available = true;
    ui.refreshNavigation();
    header.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    available = false;
    ui.refreshNavigation();
    const modifiedStale = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    header.dispatchEvent(modifiedStale);
    expect(modifiedStale.defaultPrevented).toBe(true);

    const heldEndpoint = anchors[0]!;
    heldEndpoint.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    graph.set(edge.id, { ...edge, to: { ...edge.to, portId: 'replacement' } });
    ui.refresh();
    const reassigned = new MouseEvent('click', { bubbles: true, cancelable: true });
    heldEndpoint.dispatchEvent(reassigned);
    expect(reassigned.defaultPrevented).toBe(true);
    ui.destroy();
  });

  it('opens exact details with native row activation and restores focus to the canvas', () => {
    const { publisher, edges, nodes } = scene();
    const edge = edges[0]!;
    const host = document.createElement('div');
    const canvas = document.createElement('div');
    canvas.tabIndex = 0;
    document.body.append(canvas, host);
    const select = vi.fn(() => true);
    const restoreFocus = vi.fn((previous: HTMLElement | undefined) => previous?.focus());
    const ui = new BindingChooser(host, {
      read: ({ binding }) => ({ name: publisher.name, choices: binding ? bindingChoices(undefined, [edge], nodes)
        : bindingChoices(publisher, edges, nodes), overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select, isTraced: () => true, restoreFocus, resize: () => ''
    });
    canvas.focus();
    ui.inspect({ nodeId: publisher.id }, true);
    const row = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    row.focus();
    row.click(); // Pointer, Enter and Space all activate the same native button.
    expect(select).toHaveBeenCalledExactlyOnceWith({ nodeId: publisher.id }, expect.objectContaining({ id: edge.id }), false);
    expect(row.isConnected).toBe(false);
    expect(host.querySelector('h2')?.textContent).toBe('Binding details');
    expect(host.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias 0');
    expect(control(host, 'Bindings')).toBeDefined();
    expect(document.activeElement).toBe(host.querySelector('h2'));
    ui.dismiss();
    expect(restoreFocus).toHaveBeenCalledExactlyOnceWith(canvas);
    expect(document.activeElement).toBe(canvas);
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
    cardControl.focus();
    ui.inspect({ nodeId: publisher.id });
    expect(document.activeElement).toBe(cardControl);
    ui.inspect({ nodeId: publisher.id }, true);
    expect(document.activeElement?.textContent).toBe('Bindings');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(BINDINGS_PER_PAGE);
    expect(dialog.querySelector('script')).toBeNull();
    control(dialog, 'Filter').click();
    control(dialog, 'Right overflow: 1 hidden port').click();
    expect(dialog.querySelector('#topology-binding-count')?.textContent).toBe('Right overflow · 10 bindings · 1 hidden port');
    key(document.activeElement, 'Escape');
    key(document.activeElement, 'PageDown');
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('9–10 of 10');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(2);
    key(document.activeElement, 'ArrowDown');
    expect((document.activeElement as HTMLElement).dataset.bindingId).toBe('listen-8');
    // Commit a temporary choice while keeping the existing paged inspector.
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    expect(dialog.querySelector('h2')?.textContent).toBe('Choose binding');
    key(document.activeElement, 'PageDown');
    key(document.activeElement, 'ArrowDown');
    (document.activeElement as HTMLButtonElement).click();
    expect(selected).toHaveBeenLastCalledWith({ nodeId: publisher.id, side: 'right' }, expect.objectContaining({ id: 'listen-8' }), true);
    expect(dialog.hidden).toBe(false);
    expect(document.activeElement?.getAttribute('data-binding-id')).toBe('listen-8');
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 8');
    control(dialog, 'Node menu').click();
    control(dialog, 'Card size').click();
    control(dialog, 'Fit all ports').click();
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('Not enough room to expand.');
    key(document.activeElement, 'Escape');
    key(document.activeElement, 'Escape');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    ui.dismiss();
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 8');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    (dialog.querySelector('[data-binding-id="listen-0"]') as HTMLButtonElement).click();
    expect(selected).toHaveBeenLastCalledWith({ nodeId: publisher.id, side: 'right' }, expect.objectContaining({ id: 'listen-0' }), true);
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')).toBeNull();
    expect(dialog.querySelector('#topology-binding-page')?.textContent).toBe('9–10 of 10');
    key(document.activeElement, 'PageUp');
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')?.textContent).toContain('Alias 0');
    ui.choose({ nodeId: publisher.id, side: 'right' }, true);
    traced = undefined;
    ui.dismiss();
    expect(dialog.querySelector('[aria-pressed="true"][data-binding-id]')).toBeNull();
    expect(dialog.querySelector('.canvas-binding-detail')?.hasAttribute('hidden')).toBe(true);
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
    const select = vi.fn(() => true);
    const ui = new BindingChooser(host, {
      read: () => ({ name: publisher.name, choices, overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select, isTraced: () => true, restoreFocus: () => undefined, resize: () => ''
    });
    ui.inspect({ nodeId: publisher.id }, true);
    host.querySelector<HTMLButtonElement>('[data-binding-id]')!.focus();
    ui.choose({ nodeId: publisher.id }, true);
    host.querySelector<HTMLButtonElement>('[data-binding-id]')!.click();
    const row = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    row.focus();
    select.mockClear();
    expect(row.getAttribute('aria-pressed')).toBe('true');
    choices = bindingChoices(publisher, [{ ...edge, to: { ...edge.to, portId: 'replacement' } }], nodes);
    ui.refresh();
    expect(document.activeElement).toBe(host.querySelector('h2'));
    const replacement = host.querySelector('[data-binding-id]');
    expect(replacement).not.toBe(row);
    expect(replacement?.getAttribute('aria-pressed')).toBe('false');
    row.click();
    expect(select).not.toHaveBeenCalled();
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
          : binding ? [currentBinding(graph, binding.id, binding.identity)].filter((edge): edge is FixtureEdge => !!edge) : [...graph.values()];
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
    const title = () => host.querySelector('h2')?.textContent;
    ui.inspect({ ...context, binding: saved });
    ui.choose({ ...context, overlap }, true);
    expect(preview).toEqual(candidates.map(({ id }) => id));
    expect(title()).toBe('Choose binding');
    expect(count()).toBe('9 bindings');
    expect(host.querySelectorAll('[data-binding-id]')).toHaveLength(8);

    const [retarget, removed, promoted] = candidates;
    const stale = host.querySelector<HTMLButtonElement>(`[data-binding-id="${retarget!.id}"]`)!;
    stale.focus();
    graph.set(retarget!.id, { ...retarget!, to: { ...retarget!.to, portId: 'different' } });
    graph.delete(removed!.id);
    graph.set(promoted!.id, { ...promoted!, historical: true });
    ui.refresh();
    expect(preview).toEqual(candidates.slice(2).map(({ id }) => id));
    expect(count()).toBe('7 bindings');
    expect(document.activeElement).toBe(host.querySelector('h2'));
    stale.click();
    expect(select).not.toHaveBeenCalled();

    ui.dismiss();
    expect(preview).toBeUndefined();
    expect(title()).toBe('Binding details');
    ui.choose({ ...context, overlap }, true);
    graph.delete(saved.id);
    for (const candidate of candidates) graph.delete(candidate.id);
    graph.set('unrelated', { ...prior!, id: 'unrelated' });
    ui.refresh();
    expect(preview).toBeUndefined();
    expect(title()).toBe('Bindings');
    expect(count()).toBe('1 binding');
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
    expect(dialog.querySelector('h2')?.textContent).toBe('Binding details');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias 0 · Owner');
    ui.choose({ nodeId: publisher.id, overlap }, true);
    control(dialog, 'Close').click();
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('h2')?.textContent).toBe('Binding details');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias 0');

    ui.choose({ nodeId: publisher.id, overlap }, true);
    (dialog.querySelector(`[data-binding-id="${chosen!.id}"]`) as HTMLButtonElement).click();
    expect(preview).toBeUndefined();
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('h2')?.textContent).toBe('Binding details');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('Subscriber');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('Alias 1 · Owner');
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
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('1–8 of 20');
    control(host, 'Next page').click();
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('9–16 of 20');
    const chosen = host.querySelector<HTMLButtonElement>('[data-binding-id]')!;
    const chosenId = chosen.dataset.bindingId!;
    const chosenAlias = graph.get(chosenId)!.bindingAlias!;
    chosen.focus();
    chosen.click();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelector('h2')?.textContent).toBe('Binding details');
    expect(dialog.querySelector('.canvas-binding-node-name')?.textContent).toBe('Subscriber');
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain(chosenAlias);
    expect(dialog.querySelector('.canvas-binding-detail')?.textContent).toContain('· Owner');
    expect(dialog.querySelectorAll('[data-binding-id]')).toHaveLength(0);
    expect(document.activeElement).toBe(dialog.querySelector('h2'));
    ui.destroy();
  });

  it('keeps scope and filter on Back and focuses the current binding across pages', () => {
    const { ui, publisher, host, row, button, body, title, graph, select, dialog } = inspector(overflowScene());
    ui.inspect({ nodeId: publisher.id }, true);
    button('Filter').click();
    button('Right overflow: 1 hidden port').click();
    button('Local endpoints: 1 hidden ports').click();
    const search = host.querySelector<HTMLInputElement>('[aria-label="Filter bindings"]')!;
    search.value = 'Alias';
    search.dispatchEvent(new Event('input'));
    key(search, 'Escape');
    const edge = graph.get('listen-7')!;
    const first = row(edge.id);
    first.focus();
    body().scrollTop = 43;
    first.click();
    expect(title()).toBe('Binding details');
    graph.set(edge.id, { ...edge, historical: true });
    ui.refresh();
    expect(host.querySelector('.canvas-binding-evidence')?.textContent).toBe('Last-known, unconfirmed');
    button('Next binding').focus();
    button('Next binding').click();
    expect(select).toHaveBeenLastCalledWith({ nodeId: publisher.id, side: 'right', role: 'local' }, expect.objectContaining({ id: 'listen-8' }), false);
    expect(document.activeElement).toBe(button('Next binding'));
    button('Bindings').click();
    expect(dialog().dataset.view).toBe('list');
    expect(search.value).toBe('Alias');
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('9–10 of 10');
    expect(body().scrollTop).toBe(0);
    expect(document.activeElement).toBe(row('listen-8'));
    expect(row('listen-8').getAttribute('aria-pressed')).toBe('true');

    body().scrollTop = 43;
    row('listen-8').click();
    button('Next binding').click();
    button('Bindings').click();
    expect(body().scrollTop).toBe(43);
    expect(document.activeElement).toBe(row('listen-9'));
    expect(row('listen-9').getAttribute('aria-pressed')).toBe('true');
    ui.destroy();
  });

  it('can browse a revealed overflow fan-out without selecting a retargeted wire from the old list', () => {
    const fixture = overflowScene();
    const { publisher, edges } = fixture;
    const reveal = vi.fn<ChooserActions['select']>(() => { publisher.footprint!.reveal(edges[0]!.from.portId); return true; });
    const { ui, graph, row, title, button, host } = inspector(fixture, { select: reveal });
    ui.inspect({ nodeId: publisher.id, side: 'right' }, true);
    row('listen-7').click();
    expect(bindingChoices(publisher, graph.values(), fixture.nodes, 'right')).toHaveLength(0);
    const reassigned = graph.get('listen-8')!;
    graph.set(reassigned.id, { ...reassigned, to: { ...reassigned.to, portId: 'replacement' } });
    ui.refresh();
    button('Next binding').click();
    expect(reveal).toHaveBeenLastCalledWith({ nodeId: publisher.id }, expect.objectContaining({ id: 'listen-9' }), false);
    button('Bindings').click();
    expect(title()).toBe('Bindings');
    expect(host.querySelector('#topology-binding-count')?.textContent).toContain('Right overflow · 0 bindings');
    expect(document.activeElement).toBe(host.querySelector('h2'));
    ui.destroy();
  });

  it('falls back to the original list when an active exact binding is replaced before an endpoint can be located', () => {
    const { ui, subscriber, host, graph, row, title, button, navigate, inspectionChanged } = inspector();
    const original = graph.get('listen-0')!;
    ui.inspect({ nodeId: subscriber.id }, true);
    row('listen-0').focus();
    row('listen-0').click();
    const staleControl = button('Follow Publisher');
    staleControl.focus();
    graph.set(original.id, { ...original, from: { ...original.from, portId: 'replacement' } });
    staleControl.click(); // The publication may not have refreshed this DOM yet.
    expect(navigate).not.toHaveBeenCalled();
    expect(title()).toBe('Bindings');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Binding reassigned.');
    expect(document.activeElement).toBe(host.querySelector('h2'));
    expect(inspectionChanged).toHaveBeenLastCalledWith({ nodeId: subscriber.id }, false);
    ui.destroy();
  });

  it('follows an event to its publisher and restores the owner, exact wire and camera after a different row is chosen', () => {
    const { ui, publisher, subscriber, row, button, subject, camera, select, navigate, inspectionChanged, restoreCamera } = inspector();
    ui.inspect({ nodeId: subscriber.id }, true);
    row('listen-0').click();
    button(`Follow ${publisher.name}`).click();
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'listen-0' }), 'from');
    expect(subject()).toBe(publisher.id);
    const back = button(`Back to ${subscriber.name}`);
    expect(back.title).toBe(`Back to ${subscriber.name}`);
    expect(back.getAttribute('aria-label')).toBe(`Back to ${subscriber.name}`);
    expect(back.dataset.hint).toBe(`Back to ${subscriber.name}`);
    button('Bindings').click();
    expect(document.activeElement).toBe(row('listen-0'));
    row('listen-1').click();
    button(`Back to ${subscriber.name}`).click();
    expect(select).toHaveBeenLastCalledWith({ nodeId: subscriber.id }, expect.objectContaining({ id: 'listen-0' }), false);
    expect(inspectionChanged).toHaveBeenLastCalledWith({ nodeId: subscriber.id, binding: expect.objectContaining({ id: 'listen-0' }) }, true);
    expect(restoreCamera).toHaveBeenCalledExactlyOnceWith({ x: 1, y: 2, scale: 0.8 });
    expect(camera.x).toBe(1);
    expect(subject()).toBe(subscriber.id);
    button('Bindings').click();
    expect(document.activeElement).toBe(row('listen-0'));
    expect(row('listen-0').getAttribute('aria-pressed')).toBe('true');
    ui.destroy();
  });

  it.each(['details', 'list'])('clears another binding trace when Back from %s falls back after a Follow history reassignment', view => {
    const { ui, publisher, subscriber, row, button, subject, title, graph, host, select, restoreCamera, trace } = inspector();
    ui.inspect({ nodeId: subscriber.id }, true);
    row('listen-0').click();
    button(`Follow ${publisher.name}`).click();
    button('Bindings').click();
    row('listen-1').click();
    if (view === 'list') button('Bindings').click();
    // Ordinary Bindings Back preserves a valid trace, even though the list has no exact context.
    expect(trace()?.id).toBe('listen-1');
    select.mockClear();
    const old = graph.get('listen-0')!;
    graph.set(old.id, { ...old, to: { ...old.to, portId: 'replacement' } });
    button(`Back to ${subscriber.name}`).click();
    expect(subject()).toBe(subscriber.id);
    expect(title()).toBe('Bindings');
    expect(trace()).toBeUndefined();
    expect(restoreCamera).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(host.querySelector('h2'));
    expect(host.querySelector('[data-binding-id][aria-pressed="true"]')).toBeNull();
    button('Next page').click();
    expect(row(old.id).getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Binding reassigned.');
    ui.destroy();
  });

  it('does not replay a saved view or camera if selection synchronously closes the inspector', () => {
    const duringSelect: { close?: () => void } = {};
    const { ui, subscriber, row, button, dialog, restoreCamera } = inspector(scene(), {
      select: () => { duringSelect.close?.(); return true; }
    });
    ui.inspect({ nodeId: subscriber.id }, true);
    row('listen-0').click();
    button('Follow Publisher').click();
    duringSelect.close = () => ui.close();
    button('Back to Subscriber').click();
    expect(dialog().hidden).toBe(true);
    expect(restoreCamera).not.toHaveBeenCalled();
    ui.destroy();
  });

  it('keeps the exact binding while a peer is absent and enables both peer controls without auto-following', () => {
    const { ui, subscriber, publisher, nodes, graph, host, button, subject, title, navigate } = inspector();
    const edge = graph.get('listen-9')!;
    nodes.delete(publisher.id);
    ui.inspect({ nodeId: subscriber.id, binding: { id: edge.id, identity: bindingIdentity(edge) } }, true);
    expect(title()).toBe('Binding details');
    expect(button('Follow Publisher').disabled).toBe(true);
    expect([...host.querySelectorAll('button[aria-label^="Locate "]')].filter(control => !control.closest('[hidden]'))).toHaveLength(0);
    expect([...host.querySelectorAll('button[aria-label^="Follow "]')].filter(control => !control.closest('[hidden]'))).toHaveLength(1);
    expect(host.querySelector('#topology-binding-unavailable')?.textContent).toContain('Publisher not yet on the map');
    nodes.set(publisher.id, publisher);
    ui.refreshIf(context => context.binding?.id === edge.id);
    expect(navigate).not.toHaveBeenCalled();
    expect(subject()).toBe(subscriber.id);
    expect(button('Follow Publisher').disabled).toBe(false);
    button('Follow Publisher').click();
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ id: edge.id }), 'from');
    expect(subject()).toBe(publisher.id);
    button('Bindings').click();
    expect(document.activeElement).toBe(host.querySelector('[data-binding-id="listen-9"]'));
    expect(host.querySelector('#topology-binding-page')?.textContent).toBe('9–10 of 10');
    ui.destroy();
  });

  it('restores the visited self-link socket on repeated Follow and uses the initial fallback on the second Back', () => {
    const fixture = scene();
    const owner = fixture.publisher;
    owner.ports = [
      { id: 'alias', label: 'SelfCall', direction: 'out', side: 'right', localKind: 'remote-action' },
      { id: 'action', label: 'InnerAction', direction: 'in', side: 'left', localKind: 'local-action' }
    ];
    const edge: FixtureEdge = {
      id: 'self', ownerId: owner.id, bindingKind: 'action', bindingAlias: 'SelfCall',
      from: { nodeId: owner.id, portId: 'alias' }, to: { nodeId: owner.id, portId: 'action' }
    };
    fixture.edges.splice(0, fixture.edges.length, edge);
    const { ui, button, restoreCamera } = inspector(fixture);
    ui.inspect({ nodeId: owner.id, binding: { id: edge.id, identity: bindingIdentity(edge) } }, true);
    button('Follow to InnerAction').click();
    button('Follow to SelfCall').click();
    button('Back to Publisher').click();
    expect(restoreCamera).toHaveBeenLastCalledWith({ x: 11, y: 2, scale: 0.8 }, 'to');
    button('Back to Publisher').click();
    expect(restoreCamera).toHaveBeenLastCalledWith({ x: 1, y: 2, scale: 0.8 });
    ui.destroy();
  });

  it('follows a self-link to the other socket and retains only bounded Follow history', () => {
    const { ui, publisher, graph, nodes, button, navigate, restoreCamera, host } = inspector();
    const alias = { id: 'alias', label: 'Loop alias', direction: 'out', side: 'right', localKind: 'remote-action' } as const;
    const target = { id: 'target', label: 'Target', direction: 'in', side: 'left', localKind: 'local-action' } as const;
    publisher.ports = [alias, target];
    nodes.set(publisher.id, publisher);
    const edge = { id: 'loop', ownerId: publisher.id, bindingKind: 'action', bindingAlias: alias.label,
      from: { nodeId: publisher.id, portId: alias.id }, to: { nodeId: publisher.id, portId: target.id } } as const;
    graph.set(edge.id, edge);
    ui.inspect({ nodeId: publisher.id, binding: { id: edge.id, identity: bindingIdentity(edge) } }, true);
    for (let i = 0; i < 14; i++) button(`Follow to ${i % 2 ? alias.label : target.label}`).click();
    expect(navigate.mock.calls.map(([, end]) => end)).toEqual(Array.from({ length: 14 }, (_, i) => i % 2 ? 'from' : 'to'));
    for (let i = 0; i < 12; i++) button('Back to Publisher').click();
    expect(restoreCamera).toHaveBeenCalledTimes(12);
    expect(restoreCamera).toHaveBeenLastCalledWith({ x: 21, y: 2, scale: 0.8 }, 'from');
    expect([...host.querySelectorAll('button:not([hidden])')].some(button => button.textContent === 'Back to Publisher')).toBe(false);
    ui.destroy();
  });

  it('dismisses temporary controls first and does not reopen an inspector closed during discovery', () => {
    const { ui, publisher, subscriber, host, canvas, row, button, dialog, title, graph, inspectionChanged } = inspector();
    ui.inspect({ nodeId: publisher.id }, true);
    button('Filter').click();
    key(document.activeElement, 'Escape');
    expect(document.activeElement).toBe(button('Filter'));
    row('listen-0').focus();
    const overlap = new Map([...graph.values()].slice(1, 3).map(edge => [edge.id, bindingIdentity(edge)]));
    ui.choose({ nodeId: publisher.id, overlap }, true);
    expect(title()).toBe('Choose binding');
    key(document.activeElement, 'Escape');
    expect(title()).toBe('Bindings');
    expect(document.activeElement).toBe(row('listen-0'));
    ui.inspect({ nodeId: subscriber.id }, true);
    key(document.activeElement, 'Escape');
    expect(document.activeElement).toBe(canvas);
    graph.delete('listen-0');
    ui.refresh();
    expect(dialog().hidden).toBe(true);
    expect(host.querySelector('h2')?.textContent).toBe('Bindings');
    expect(inspectionChanged).toHaveBeenLastCalledWith(undefined, true);
    ui.destroy();
  });
});

import { describe, expect, it } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { declaredBindings, hasConfiguredAliases } from '../src/experiments/konva-canvas/declared-bindings';
import { ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import { prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';

function definition(alias: string, kind: 'action' | 'event') {
  return { type: 'object', title: alias, properties: { node: { type: 'string' }, [kind]: { type: 'string' } } };
}

function schema(actions: Record<string, unknown>, events: Record<string, unknown>) {
  return { type: 'object', title: 'Remote', desc: 'Holds all the remote bindings.', properties: {
    actions: { type: 'object', title: 'Actions', properties: actions },
    events: { type: 'object', title: 'Events', properties: events }
  } };
}

describe('declared remote bindings', () => {
  it('detects aliases in either kind without depending on row activity', () => {
    expect(hasConfiguredAliases({ actions: { Ready: { node: 'Offline' } } })).toBe(true);
    expect(hasConfiguredAliases({ events: { Changed: {} } })).toBe(true);
    expect(hasConfiguredAliases({})).toBe(false);
    expect(hasConfiguredAliases({ actions: {}, events: {} })).toBe(false);
  });

  it('filters active and inactive aliases by kind using Java SimpleName matching', () => {
    const bindings: NodelRemoteBindings = {
      actions: { 'Power On': { node: 'Lamp', action: 'Enable' }, 'Legacy Action': { node: 'Old' } },
      events: { 'DisplayPower': { node: 'Screen', event: 'Power' }, 'Legacy Event': { node: 'Old' } },
      extra: 'preserved'
    };
    const result = declaredBindings(bindings, schema({ 'power on': definition('power on', 'action') }, {
      'Display Power': definition('Display Power', 'event')
    }));
    expect(result).toEqual({ actions: { 'Power On': { node: 'Lamp', action: 'Enable' } },
      events: { DisplayPower: { node: 'Screen', event: 'Power' } }, extra: 'preserved' });
    expect(result).not.toBe(bindings);
    expect(bindings.actions).toHaveProperty('Legacy Action');
    expect(bindings.events).toHaveProperty('Legacy Event');
  });

  it('preserves saved aliases when schema is absent, incomplete, or malformed', () => {
    const bindings: NodelRemoteBindings = { actions: { Kept: { node: 'A' } }, events: { AlsoKept: { node: 'B' } } };
    const malformed = schema({ Kept: { type: 'object' } }, {});
    for (const unknown of [undefined, {}, { type: 'object', title: 'Remote', desc: 'Holds all the remote bindings.' },
      { ...schema({}, {}), properties: { actions: [] } }, malformed, { type: 'array', items: {} }]) {
      expect(declaredBindings(bindings, unknown)).toBe(bindings);
    }
  });

  it('accepts minimal and metadata-varied structural schemas without relying on labels', () => {
    const bindings: NodelRemoteBindings = { actions: { Ready: { node: 'A' }, Gone: { node: 'B' } } };
    expect(declaredBindings(bindings, { type: 'object', properties: {} })).toEqual({ actions: {} });
    const varied = { type: 'object', title: 'Renamed Remote', description: 'Schema metadata can vary.', version: 3,
      properties: { actions: { type: 'object', title: 'Commands', custom: true, properties: {
        Ready: { type: 'object', title: 'A different alias label', description: 'Still declared.', properties: {
          node: { type: 'string', title: 'Target node' }, action: { type: 'string', format: 'endpoint' }, optional: { type: 'boolean' }
        } }
      } } } };
    expect(declaredBindings(bindings, varied)).toEqual({ actions: { Ready: { node: 'A' } } });
  });

  it('treats authoritative empty or missing kind sections as having no declared aliases', () => {
    const bindings: NodelRemoteBindings = { actions: { Gone: { node: 'Peer', action: 'Run' } }, events: { GoneToo: { node: 'Peer', event: 'Done' } } };
    expect(declaredBindings(bindings, schema({}, {}))).toEqual({ actions: {}, events: {} });
    const onlyEvents = { type: 'object', title: 'Remote', desc: 'Holds all the remote bindings.', properties: {
      events: { type: 'object', title: 'Events', properties: { GoneToo: definition('GoneToo', 'event') } }
    } };
    expect(declaredBindings(bindings, onlyEvents)).toEqual({ actions: {}, events: bindings.events });
  });

  it('removes undeclared aliases from topology counts and wires without creating their referenced nodes', () => {
    const filtered = declaredBindings({
      actions: { Active: { node: 'Projector', action: 'On' }, Dormant: { node: 'Unused Action Peer', action: 'Run' } },
      events: { Changed: { node: 'Sensor', event: 'Value' }, DormantEvent: { node: 'Unused Event Peer', event: 'Read' } }
    }, schema({ Active: definition('Active', 'action') }, { Changed: definition('Changed', 'event') }));
    const owner = ownerFromName('Owner');
    const { prepared: graph, followUpOwners } = prepareRemoteOwnerInspection(owner, filtered, new Map());
    expect(graph.nodes.get(owner.id)?.bindingCounts).toEqual({ set: 2, total: 2 });
    expect(followUpOwners?.map(row => row.name).sort()).toEqual(['Projector', 'Sensor']);
    expect([...graph.nodes.values()].map((node) => node.name).sort()).toEqual(['Owner', 'Projector', 'Sensor']);
    expect([...graph.connections.values()].map((connection) => connection.kind).sort()).toEqual(['action', 'event']);
  });
});

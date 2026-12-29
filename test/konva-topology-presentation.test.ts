import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BindingChooser, type BindingChoice } from '../src/experiments/konva-canvas/binding-chooser';
import type { BindingHealthState } from '../src/experiments/konva-canvas/binding-health';
import { buildLocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { projectLocalCardStatus } from '../src/experiments/konva-canvas/local-projection';
import type { RemoteEnrichmentFailure } from '../src/experiments/konva-canvas/remote-enrichment';
import type { WiringSample } from '../src/experiments/konva-canvas/topology-diagnostics';
import {
  addressReasonLabel, addressReasons, addressStateLabel, addressStates, bindingRuntimeDetail, bindingRuntimePresentation, bindingRuntimeSummary, discoveryOutcomeLabels, failureInspectionKeys, hostPresentation, hostStates,
  inspectionKeyForFailure, inspectionKeyForResult, inspectionPresentation, inspectionStates, mapKeyCopy, mapKeyGroups, presencePresentation, presenceStates,
  socketPresentation, socketStates, wireColourRole, wireOpacity, wirePaintPattern, wirePresentationKey, wireStates, wireVisualKey
} from '../src/experiments/konva-canvas/topology-presentation';

const mapKeyRow = (key: string) => mapKeyGroups().flatMap(group => group.rows).find(row => row.keys.includes(key));

describe('table-driven topology presentation', () => {
  it('derives Map key consumer copy from the live presentation rows', () => {
    const original = wireStates.wired.label;
    const originalFault = wireStates.fault.label;
    const originalPresence = presenceStates.lost.label;
    try {
      expect(mapKeyRow('wired')?.label).toBe('Wired');
      Object.assign(wireStates.wired, { label: 'Changed wired row' });
      expect(mapKeyRow('wired')?.label).toBe('Wired');
      Object.assign(wireStates.fault, { label: 'Changed fault row' });
      expect(bindingRuntimeDetail({ status: 'fault', state: 'Fault', reason: 'Missing' })).toBe('Changed fault row: Missing. Last reported runtime state: Fault.');
      Object.assign(presenceStates.lost, { label: 'Changed discovery row' });
      expect(presencePresentation('lost').label).toBe('Changed discovery row');
      expect(mapKeyRow('lost')?.label).toBe('No longer discovered');
    } finally {
      Object.assign(wireStates.wired, { label: original });
      Object.assign(wireStates.fault, { label: originalFault });
      Object.assign(presenceStates.lost, { label: originalPresence });
    }
  });

  it('projects canvas roles into labelled legend samples for each state', () => {
    const grouped = mapKeyGroups().flatMap(group => group.rows);
    expect(grouped).toHaveLength(17);
    const membership = grouped.flatMap(row => row.keys);
    expect(membership).toHaveLength(new Set(membership).size);
    expect(membership.sort()).toEqual([
      ...Object.keys(wireStates), ...Object.keys(inspectionStates), ...Object.keys(presenceStates).filter(key => key !== 'none'),
      ...Object.keys(hostStates), 'action', 'event', 'selection', 'fault-count', 'local-socket', 'remote-socket'
    ].sort());
    for (const key of Object.keys(wireStates)) expect(mapKeyRow(key)?.keys).toContain(key);
    expect(mapKeyRow('wired')?.sample).toMatchObject({ shape: 'lines', lines: (['action', 'event'] as const).map(kind => ({ kind, ink: wireColourRole(wireStates.wired.colour, kind), pattern: wireStates.wired.pattern, opacity: wireOpacity(wireStates.wired) })) });
    expect(mapKeyRow('historical')?.description).toContain('Subdued dashed action blue/event teal');
    expect(mapKeyRow('unconfirmed')?.keys).toEqual(['unconfirmed', 'transitional']);
    expect(mapKeyRow('fault')?.sample).toMatchObject({ shape: 'lines', faultMark: '!' });
    expect(wireOpacity(wireStates.historical)).toBe(0.56);
    expect(wireOpacity(wireStates.historical, true)).toBe(0.9);
    expect(wireOpacity(wireStates.transitional)).toBe(1);
    expect(mapKeyCopy.fault).toMatch(/owner evidence.*repeated transitional reports/);
    expect(mapKeyRow('read')?.keys).toEqual(['read', 'partial']);
    const mutedKeys = Object.keys(inspectionStates).filter(key => inspectionStates[key as keyof typeof inspectionStates].fill === 'muted');
    expect(mapKeyRow('not-inspected')?.keys).toEqual(mutedKeys);
    expect(mapKeyRow('not-inspected')?.explanation).toContain('does not mean offline');
    expect(mapKeyRow('unresolved')?.keys).toEqual(['unresolved', 'missing']);
    expect(mapKeyRow('none')).toBeUndefined();
    expect(mapKeyRow('selection')).toMatchObject({ sample: { shape: 'card', innerRing: true } });
    expect(mapKeyRow('action')?.sample).toMatchObject({ shape: 'lines', lines: [{ arrow: true, kind: 'action' }] });
    expect(mapKeyRow('event')?.sample).toMatchObject({ shape: 'lines', lines: [{ arrow: true, kind: 'event' }] });
    expect(mapKeyRow('local-socket')?.sample).toMatchObject({ shape: 'sockets', sockets: [{ state: 'local', kind: 'action' }, { state: 'local', kind: 'event' }] });
    expect(mapKeyRow('remote-socket')?.sample).toEqual({ shape: 'sockets', sockets: [{ state: 'remote', kind: 'action' }, { state: 'remote', kind: 'event' }] });
    const socketSamples = grouped.flatMap(({ sample }) => sample.shape === 'sockets' ? sample.sockets : []);
    const legendSocketStates = new Set<string>(socketSamples.map(({ state }) => state));
    expect(Object.keys(socketStates).filter(state => !legendSocketStates.has(state))).toEqual(['synthetic']);
    expect(socketStates).toEqual({ local: { fill: 'kind', stroke: 'kind' }, remote: { fill: 'surface', stroke: 'kind' }, synthetic: { fill: 'surface', stroke: 'wire' } });
    expect(socketPresentation('local', 'action')).toEqual({ fill: 'kind', stroke: 'kind', ink: 'action' });
    expect(socketPresentation('remote', 'event')).toEqual({ fill: 'surface', stroke: 'kind', ink: 'event' });
    expect(socketPresentation('synthetic')).toEqual({ fill: 'surface', stroke: 'wire', ink: 'wire' });
    expect(mapKeyRow('fault-count')?.sample).toMatchObject({ shape: 'count', value: 3 });
    expect(mapKeyRow('read')?.explanation).toBe('All or part of the binding configuration was read');
  });

  it('updates visual copy and ink together when a wire row changes', () => {
    const original = { ...wireStates.historical };
    try {
      Object.assign(wireStates.historical, { pattern: 'solid', colour: 'danger', opacity: undefined });
      expect(mapKeyRow('historical')).toMatchObject({
        description: 'solid danger-colour (in standard colours) line.',
        sample: { lines: [{ ink: 'danger', pattern: 'solid', opacity: 1 }, { ink: 'danger', pattern: 'solid', opacity: 1 }] }
      });
      expect(wirePaintPattern('historical')).toBe('solid');
    } finally {
      Object.assign(wireStates.historical, original);
    }
  });
  it('defines each wire state and applies historical-before-runtime precedence', () => {
    expect(Object.keys(wireStates).sort()).toEqual(['fault', 'historical', 'transitional', 'unconfirmed', 'wired']);
    expect(wireStates.historical.pattern).toBe('dashed');
    expect(wireStates.fault).toMatchObject({ colour: 'danger', pattern: 'solid', faultMarker: true });
    expect(wireStates.wired.pattern).toBe('solid');
    expect(wireStates.transitional.pattern).toBe('dotted');
    expect(wireStates.unconfirmed.pattern).toBe('dotted');
    expect(wireStates.fault.explanation).toMatch(/owner reported.*repeated owner reports remained transitional \(Resolved or Empty\)/);
    const statuses: readonly [BindingHealthState | undefined, string][] = [
      ['fault', 'fault'], ['wired', 'wired'], ['transitional', 'transitional'], ['unknown', 'unconfirmed'], [undefined, 'unconfirmed']
    ];
    for (const [status, expected] of statuses) expect(wirePresentationKey(false, status)).toBe(expected);
    expect(wirePresentationKey(true, 'wired')).toBe('historical');
    expect(wirePresentationKey(true, 'fault')).toBe('historical');
  });

  it('keeps real current statuses visually distinct from historical and confirmed wires', () => {
    expect(wireStates.historical.pattern).toBe('dashed');
    expect(wireStates.wired.pattern).toBe('solid');
    expect(wireStates.fault.pattern).toBe('solid');
    expect(wireStates.transitional.pattern).toBe('dotted');
    expect(wireStates.unconfirmed.pattern).toBe('dotted');
    expect(wirePresentationKey(false, undefined)).toBe('unconfirmed');
    expect(wirePresentationKey(false, 'unknown')).toBe('unconfirmed');
    expect(wirePresentationKey(false, 'transitional')).toBe('transitional');
    expect(wirePresentationKey(true, 'transitional')).toBe('historical');
  });

  it('keeps generic synthetic paint solid without assigning runtime evidence', () => {
    expect(wirePaintPattern(wirePresentationKey(false, undefined), true)).toBe('solid');
    expect(wirePaintPattern(wirePresentationKey(false, 'unknown'), true)).toBe('solid');
    expect(wirePaintPattern(wirePresentationKey(false, 'transitional'))).toBe('dotted');
    expect(wirePaintPattern(wirePresentationKey(true, undefined), true)).toBe('dashed');
    expect(wirePresentationKey(false, undefined)).toBe('unconfirmed');
  });

  it('compares wire visual roles rather than semantic state names', () => {
    expect(wireVisualKey('unconfirmed')).toBe(wireVisualKey('transitional'));
    expect(wireVisualKey('wired')).not.toBe(wireVisualKey('unconfirmed'));
    expect(wireVisualKey('historical')).not.toBe(wireVisualKey('unconfirmed'));
    expect(wireVisualKey('fault')).not.toBe(wireVisualKey('wired'));
  });

  it('defines every inspection row and resolves each key to its accessible copy', () => {
    const keys = ['read', 'partial', 'not-inspected', 'unreachable', 'invalid-response', 'identity-unresolved', 'invalid-discovery',
      'lookup-failed', 'no-route', 'route-blocked', 'cutoff', 'inspection-failed', 'saved-unconfirmed', 'saved-not-found'];
    expect(Object.keys(inspectionStates).sort()).toEqual(keys.sort());
    for (const [key, row] of Object.entries(inspectionStates)) {
      expect(inspectionPresentation(key as keyof typeof inspectionStates)).toBe(row);
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.explanation.length).toBeGreaterThan(0);
    }
    expect(inspectionStates.read.fill).toBe('normal');
    expect(inspectionStates.partial.fill).toBe('normal');
    expect(inspectionStates['saved-unconfirmed'].label).toBe('Unconfirmed / last seen');
    expect(inspectionStates['saved-not-found'].label).toBe('Not found in this scan');
    expect(Object.entries(inspectionStates).filter(([key]) => !['read', 'partial'].includes(key)).every(([, row]) => row.fill === 'muted')).toBe(true);
  });

  it('maps all enrichment failures to one typed inspection key', () => {
    const failures: readonly RemoteEnrichmentFailure[] = ['lookup-timeout', 'lookup-transport', 'lookup-invalid-data', 'lookup-limited',
      'lookup-interrupted', 'no-route', 'policy-blocked', 'timeout', 'transport', 'invalid-data', 'prepare-failed'];
    expect(Object.keys(failureInspectionKeys).sort()).toEqual([...failures].sort());
    for (const failure of failures) expect(inspectionKeyForFailure(failure)).toBe(failureInspectionKeys[failure]);
    expect(inspectionKeyForFailure('lookup-timeout')).toBe('lookup-failed');
    expect(inspectionKeyForFailure('policy-blocked')).toBe('route-blocked');
    expect(inspectionKeyForResult({ outcome: 'partial' })).toBe('partial');
    expect(inspectionKeyForResult({ outcome: 'cutoff' })).toBe('cutoff');
    expect(inspectionKeyForResult({ outcome: 'unsuccessful', reason: 'timeout' })).toBe('unreachable');
    expect(inspectionKeyForResult({ outcome: 'unsuccessful', reason: 'policy-blocked', issues: ['identity-conflict'] })).toBe('identity-unresolved');
  });

  it('defines every presence row and host glyph/label selector', () => {
    expect(Object.keys(presenceStates).sort()).toEqual(['lost', 'missing', 'none', 'unresolved']);
    for (const [key, row] of Object.entries(presenceStates)) {
      expect(presencePresentation(key as keyof typeof presenceStates)).toBe(row);
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.explanation.length).toBeGreaterThan(0);
    }
    expect(presenceStates.none.outline).toBe('ordinary');
    expect(presenceStates.unresolved.outline).toBe('amber');
    expect(presenceStates.missing.outline).toBe('amber');
    expect(presenceStates.lost.outline).toBe('red');
    expect(hostStates).toEqual({ local: { glyph: 'house', label: 'Hosted on this page’s Nodel server' },
      remote: { glyph: 'arrow', label: 'Advertised host' }, unknown: { glyph: 'question', label: 'Host location is unknown' } });
    for (const [key, row] of Object.entries(hostStates)) expect(hostPresentation(key as keyof typeof hostStates)).toBe(row);
  });

  it('provides one complete discovery outcome vocabulary', () => {
    expect(Object.keys(discoveryOutcomeLabels).sort()).toEqual(['cutoff', 'failed', 'invalid', 'lookup-failed', 'no-route', 'partial', 'route-blocked', 'unreachable']);
    expect(Object.values(discoveryOutcomeLabels).every(label => label.length > 0)).toBe(true);
  });

  it('renders binding details from the same wire rows without changing current copy', () => {
    const fault = { status: 'fault' as const, reason: 'Missing endpoint', state: 'MissingActionPoint', checkedAt: 10 };
    const wired = { status: 'wired' as const, reason: '', state: 'Wired', checkedAt: 10 };
    const transitional = { status: 'transitional' as const, reason: 'Still resolving', state: 'Resolved', checkedAt: 10 };
    expect(bindingRuntimeDetail(fault)).toBe('Binding fault: Missing endpoint. Last reported runtime state: MissingActionPoint.');
    expect(bindingRuntimeSummary(fault, '5s ago')).toBe('Binding fault: Missing endpoint. Last reported runtime state: MissingActionPoint. Sample checked 5s ago. This reports wiring state, not action execution or event delivery.');
    expect(bindingRuntimeDetail(wired)).toBe('Last reported runtime state: Wired.');
    expect(bindingRuntimeDetail(transitional)).toBe('Last reported runtime state: Resolved. Reason: Still resolving.');
    expect(wireStates[wirePresentationKey(false, fault.status)].faultMarker).toBe(true);
    expect(wireStates[wirePresentationKey(false, wired.status)].faultMarker).toBe(false);
  });

  it('updates chooser row and detail copy and ink when the shared fault row changes', () => {
    const choice: BindingChoice = {
      id: 'wire', identity: 'assignment', kind: 'action', alias: 'Run', ownerId: 'Owner', accessibleName: 'Action call: Owner, Run to Peer, Go',
      from: { nodeId: 'Owner', nodeName: 'Owner', endpointName: 'Run', owner: true },
      to: { nodeId: 'Peer', nodeName: 'Peer', endpointName: 'Go', owner: false }
    };
    const sample: WiringSample = {
      kind: 'action', alias: 'Run', targetKey: 'Peer', endpoint: 'Go', state: 'MissingActionPoint', status: 'fault',
      reason: 'Missing endpoint', fault: true, checkedAt: Date.now()
    };
    const host = document.createElement('div');
    document.body.append(host);
    const chooser = new BindingChooser(host, {
      read: () => ({ name: 'Owner', choices: [choice], overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false }),
      select: () => true, isTraced: () => false, resize: () => '', restoreFocus: () => undefined, sample: () => sample
    });
    const original = { ...wireStates.fault };
    const evidenceInk = '--canvas-binding-evidence-ink';
    try {
      chooser.setWireInk({ action: '#123456', event: '#234567', danger: '#345678', wire: '#456789' });
      chooser.inspect({ nodeId: 'Owner' });
      const row = host.querySelector<HTMLButtonElement>('[data-binding-id="wire"]')!;
      const marker = row.querySelector<HTMLElement>('.canvas-binding-fault')!;
      expect(row.title).toBe('Runtime binding fault: Missing endpoint');
      expect(row.getAttribute('aria-description')).toBe(row.title);
      expect(marker.getAttribute('aria-label')).toBe('Binding fault: Missing endpoint');
      expect(row.style.getPropertyValue(evidenceInk)).toBe('var(--canvas-binding-ink-danger)');

      Object.assign(wireStates.fault, { label: 'Renamed fault', colour: 'kind' });
      chooser.refreshDiagnostics(new Set(['Owner']));
      expect(row.title).toBe('Runtime renamed fault: Missing endpoint');
      expect(row.getAttribute('aria-description')).toBe(row.title);
      expect(marker.getAttribute('aria-label')).toBe('Renamed fault: Missing endpoint');
      expect(bindingRuntimeDetail(sample)).toBe('Renamed fault: Missing endpoint. Last reported runtime state: MissingActionPoint.');
      expect(row.style.getPropertyValue(evidenceInk)).toBe('var(--canvas-binding-ink-action)');

      row.click();
      const detail = host.querySelector<HTMLElement>('.canvas-binding-wiring-status')!;
      expect(detail.closest('[hidden]')).toBeNull();
      expect(detail.textContent).toContain('Renamed fault: Missing endpoint. Last reported runtime state: MissingActionPoint. Sample checked');
      expect(detail.getAttribute('aria-label')).toContain('Renamed fault: Missing endpoint. Last reported runtime state: MissingActionPoint. Sample checked');
      expect(detail.style.getPropertyValue(evidenceInk)).toBe('var(--canvas-binding-ink-action)');
      expect(host.querySelector<HTMLElement>('.canvas-binding-chooser')?.style.getPropertyValue('--canvas-binding-ink-action')).toBe('#123456');
      Object.assign(wireStates.fault, { faultMarker: false });
      chooser.refreshDiagnostics(new Set(['Owner']));
      expect(detail.style.getPropertyValue(evidenceInk)).toBe('');
      expect(detail.dataset.fault).toBe('false');
    } finally {
      Object.assign(wireStates.fault, original);
      chooser.destroy();
      host.remove();
    }
  });

  it('uses the shared unconfirmed explanation even when checks are disabled', () => {
    const { explanation } = wireStates.unconfirmed;
    try {
      Object.assign(wireStates.unconfirmed, { explanation: 'Changed unconfirmed evidence' });
      for (const enabled of [true, false]) {
        const detail = bindingRuntimePresentation(false, enabled, 'action');
        expect(detail.state).toBe(enabled ? 'unconfirmed' : 'disabled');
        expect(detail.text).toContain('Changed unconfirmed evidence');
        expect(detail.text.includes('Runtime wiring checks are disabled')).toBe(!enabled);
        expect(detail.ink).toBeUndefined();
      }
      expect(mapKeyRow('unconfirmed')?.explanation).toContain('Changed unconfirmed evidence');
      expect(bindingRuntimePresentation(true, false, 'action')).toEqual({
        state: 'historical', text: `${wireStates.historical.label}. ${wireStates.historical.explanation}`
      });
    } finally { Object.assign(wireStates.unconfirmed, { explanation }); }
  });

  it('projects inspection tooltip wording from the same row as the card label', () => {
    const node = [...buildLocalGraph({ locals: [{ name: 'Owner', readState: 'unread', readFailure: 'unreachable' }] }).nodes.values()][0]!;
    const original = { ...inspectionStates.unreachable };
    try {
      Object.assign(inspectionStates.unreachable, { label: 'Changed inspection', tooltipSuffix: ' with detail.' });
      expect(projectLocalCardStatus(node)).toMatchObject({
        displayStatus: 'Changed inspection', tooltip: expect.stringContaining('Changed inspection with detail.')
      });
      expect(mapKeyRow('unreachable')?.label).toBe('Not inspected');
      expect(mapKeyRow('unreachable')?.explanation).toContain('Inspection is pending or unavailable');
    } finally { Object.assign(inspectionStates.unreachable, original); }
  });

  it('defines and selects every address state and reason label', () => {
    expect(Object.keys(addressStates).sort()).toEqual(['conflict', 'incomplete', 'no-readable-configuration', 'pending', 'selected']);
    for (const [key, row] of Object.entries(addressStates)) expect(addressStateLabel(key as keyof typeof addressStates)).toBe(row.label);
    const reasons = ['only-complete', 'agreement', 'no-route', 'partial', 'read-failed', 'unsafe-route', 'mixed-content', 'address-limit',
      'retained-limit', 'discovery-limited', 'unattempted', 'comparison-limit', 'identity-conflict', 'configuration-disagreement',
      'unresolved-disagreement', 'inventory-pending', 'lookup-required'];
    expect(Object.keys(addressReasons).sort()).toEqual(reasons.sort());
    for (const [key, label] of Object.entries(addressReasons)) {
      expect(addressReasonLabel(key as keyof typeof addressReasons)).toBe(label);
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it('keeps visible consumers on the shared tables and forbids English-state round trips', () => {
    const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    const projection = source('src/experiments/konva-canvas/local-projection.ts');
    const canvas = source('src/experiments/konva-canvas/main.ts');
    const css = source('src/experiments/konva-canvas/style.css');
    const mapKey = canvas.match(/function createMapKey\([\s\S]*?\n}\n/)?.[0] ?? '';
    const wirePaint = canvas.match(/function paintWire\([\s\S]*?\n}\n/)?.[0] ?? '';
    const chooser = source('src/experiments/konva-canvas/binding-chooser.ts');
    const chooserCss = source('src/experiments/konva-canvas/binding-chooser.css');
    const cardTooltip = projection.match(/function cardTooltip\([\s\S]*?\n}\n/)?.[0] ?? '';
    const lifecycle = canvas.match(/function syncFrozen\([\s\S]*?\n}\n/)?.[0] ?? '';
    const discovery = source('src/experiments/konva-canvas/discovery-panel.ts');
    const issues = source('src/experiments/konva-canvas/discovery-issues.ts');
    const remembered = source('src/experiments/konva-canvas/remembered-projection.ts');
    const reconcile = source('src/experiments/konva-canvas/owner-reconciliation.ts');
    const preview = source('src/experiments/konva-canvas/preview-coordinator.ts');
    const enrichment = source('src/experiments/konva-canvas/local-enrichment-projection.ts');
    const presentation = source('src/experiments/konva-canvas/topology-presentation.ts');
    expect(projection).toContain('inspectionPresentation(subtitleKey).label');
    expect(cardTooltip).toContain('inspectionTooltip(key, node.bindingCounts)');
    expect(cardTooltip).not.toMatch(/Unreachable|Inspection succeeded|key\s*===|binding count is unavailable/);
    expect(canvas).toContain('inspectionPresentation(node.inspectionKey).fill');
    expect(canvas).toContain('wireStates[wirePresentationKey');
    expect(wirePaint).toContain('wirePaintPattern(presentationKey, synthetic)');
    expect(wirePaint).toMatch(/context\.save\(\);[\s\S]*context\.restore\(\);/);
    expect(canvas).toContain('!!tracePaint?.isVisible()');
    expect(canvas).toContain('presencePresentation(presence ?? \'none\')');
    expect(chooser).toContain('addressStateLabel(address.state)');
    expect(chooser).toContain('addressReasonLabel(address.reason)');
    expect(chooser).toContain('bindingRuntimePresentation(');
    expect(chooser).toContain('bindingRuntimeListFault(');
    expect(chooser).not.toMatch(/Runtime wiring checks are disabled|Current runtime state is unconfirmed|wireStates\./);
    expect(chooserCss).toContain('var(--canvas-binding-evidence-ink');
    expect(chooserCss).not.toMatch(/--nodel-danger|\bMark\b/);
    expect(canvas).toContain('bindingChooser?.setWireInk(colors.wireInk)');
    expect(lifecycle).toContain('bindingChooser?.setSuspended(true)');
    expect(lifecycle).toContain('bindingChooser?.setSuspended(false)');
    expect(remembered).toContain("card.inspectionKey = 'saved-unconfirmed'");
    expect(remembered).toContain('inspectionPresentation(card.inspectionKey).label');
    expect(remembered).not.toContain("card.displayStatus = card.displayQualifier = 'Unconfirmed / last seen'");
    expect(canvas).toContain('if (inspectionChanged)');
    expect(canvas).toContain('syncCardInk(node, shapes);');
    expect(canvas).toContain('syncCardText(node, shapes);');
    expect(canvas).toContain('colors.presenceInk[presencePresentation(presence ?? \'none\').outline]');
    expect(canvas).toContain('colors.inspectionInk[inspectionFill(node)]');
    expect(canvas).toContain('colors.wireInk[wireColourRole(wireStates.fault.colour)]');
    expect(mapKey).toContain('mapKeyGroups()');
    expect(mapKey).toContain('item.dataset.hint = description');
    expect(mapKey).toContain('accessible.textContent = description');
    expect(mapKey).toContain('ring.style.borderColor = colors.activeEdge');
    expect(mapKey).not.toMatch(/action blue|event teal|danger-colour|caller → target|publisher → subscriber|card (?:fill|outline)|colors\.selection/);
    expect(css).not.toMatch(/\.canvas-map-key[^\n]*\[data-/);
    expect(presentation).toContain("result.issues?.includes('identity-conflict')");
    for (const consumer of [reconcile, preview, enrichment]) expect(consumer).toContain('inspectionKeyForResult(result)');
    for (const consumer of [reconcile, preview, enrichment]) expect(consumer).not.toMatch(/result\.issues\.includes\('identity-conflict'\)\s*\?/);
    expect(issues).toContain('addressStateLabel(owner.address.state)');
    expect(issues).toContain('addressReasonLabel(owner.address.reason)');
    expect(discovery).toContain('discoveryOutcomeLabels');
    expect(projection).toContain("node.inspectionState === 'failed') return 'inspection-failed'");
    expect(projection).not.toMatch(/displayStatus\s*===\s*['"]|displayQualifier\s*===\s*['"]|displayFailure|outcome\s*===\s*['"]Unreachable['"]|displayQualifier.*\.includes\(/);
    expect(canvas).not.toMatch(/displayQualifier\s*===\s*['"]|displayStatus\s*===\s*['"]|\.includes\(['"](?:Not inspected|Unreachable|Identity unresolved|Invalid response)['"]\)|presence\s*===\s*['"](?:lost|missing)['"]\s*\?|sample\.fault\s*\?\s*colors\./);
    expect(canvas).not.toMatch(/sample\??\.fault|outline\s*===\s*['"](?:amber|red)['"]\s*\?/);
    expect(chooser.match(/sample\??\.fault|binding fault:|last reported runtime state:|sample checked/i)).toBeNull();
    for (const consumer of [discovery, issues]) expect(consumer).not.toMatch(/sample\??\.fault/);
    expect(remembered).not.toMatch(/displayStatus\s*=\s*displayQualifier\s*=\s*['"]Unconfirmed \/ last seen['"]|displayQualifier\s*===/);
    expect(chooser).not.toMatch(/address\.reason\.replaceAll|address\.state\s*===\s*['"](?:selected|conflict|incomplete|pending)['"]/);
    for (const consumer of [discovery, issues]) expect(consumer).not.toMatch(/const labels: Record<typeof address\.state|const reasons: Record<typeof address\.reason/);
  });
});

// @vitest-environment jsdom

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { actionBindingsForPhase, parseActionBindings, type ActionBinding } from '../src/data/action-bindings';
import { parseSignalBindings, type SignalBinding } from '../src/data/signal-bindings';
import { isStrictActionBindingList } from '../src/utils/action-binding-validation';
import { confirmRequestFromAttributes, NODEL_CONFIRM, shouldConfirm, type NodelConfirmDetail } from '../src/data/confirm';
import { installControlRuntime, type NodelControlSignalState } from '../src/data/control-runtime';
import type { NodelPage } from '../src/components/nodel-page';
import '../src/components/nodel-page';
import '../src/components/nodel-fader';
import '../src/components/nodel-meter';
import '../src/components/nodel-image';
import '../src/components/nodel-pad';
import '../src/components/nodel-palette';
import '../src/components/nodel-readout';
import '../src/components/nodel-segmented';
import '../src/components/nodel-select';
import '../src/components/nodel-shortcut';
import '../src/components/nodel-status';
import '../src/components/nodel-stepper';
import '../src/components/nodel-toggle';
import '../src/components/nodel-text';
import { flush } from './helpers';
import { componentContractDocument, diffComponentContracts, validateComponentContract, type ComponentContract } from '../src/component-contract';
// @ts-expect-error Release validators are intentionally plain Node ESM.
import { validateComponentContractArtifact } from '../scripts/component-contract-validator.mjs';

type SignalUse = SignalBinding & { path: string[] };
type BindingUse = ActionBinding | SignalUse;
interface BindingFixture { html: string; actions: string[]; signals: string[]; uses?: BindingUse[]; expectedSchemas?: { actions: Record<string, object | null>; signals: Record<string, object | null> }; absenceReasons?: { actions: Record<string, string>; signals: Record<string, string> }; }

const actionAttribute = /^(?:actions?|join|action-on|action-off|(?:up|down|left|right|center)-actions?)$/;
const signalAttribute = /^(?:signals?|join|options-signal)$/;
// Independent inventory of the authored runtime entry points. Common visibility
// applies independently; these layout/theme and advanced elements add no points.
const layoutOnly = 'toolbar row column footer control-grid control-space group template collapse theme-toggle';
const coreOnly = 'description node-list add-node node-menu diagnostics host-log diagnostic-charts toolkit console log actsig params bindings editor link topology';
const actionInventory: Record<string, { phases: string; defaultPhase?: string; join?: string; aliases?: Record<string, string>; directional?: boolean }> = {
  page: { phases: 'activate', defaultPhase: 'activate' },
  button: { phases: 'click press release', defaultPhase: 'click', join: 'click', aliases: { 'action-on': 'press', 'action-off': 'release' } },
  toggle: { phases: 'toggle on off', defaultPhase: 'toggle', join: 'toggle' },
  segmented: { phases: 'select', defaultPhase: 'select', join: 'select' },
  select: { phases: 'select', defaultPhase: 'select', join: 'select' },
  fader: { phases: 'live commit', defaultPhase: 'commit', join: 'commit' },
  stepper: { phases: 'live commit increase decrease', defaultPhase: 'commit', join: 'commit' },
  pad: { phases: 'click press release', directional: true },
  palette: { phases: 'select live commit', join: 'select commit' },
  shortcut: { phases: 'trigger', defaultPhase: 'trigger' }
};
const signalInventory: Record<string, { targets: string; defaultTarget?: string; join?: boolean; options?: boolean; aggregates?: string }> = {
  app: { targets: 'title', defaultTarget: 'title' },
  button: { targets: 'active label disabled', defaultTarget: 'active', join: true, aggregates: 'active disabled' },
  toggle: { targets: 'state label disabled', defaultTarget: 'state', join: true, aggregates: 'disabled' },
  segmented: { targets: 'value label disabled options', defaultTarget: 'value', join: true, options: true, aggregates: 'disabled' },
  select: { targets: 'value label disabled options', defaultTarget: 'value', join: true, options: true, aggregates: 'disabled' },
  fader: { targets: 'value label disabled', defaultTarget: 'value', join: true, aggregates: 'disabled' },
  stepper: { targets: 'value label disabled', defaultTarget: 'value', join: true, aggregates: 'disabled' },
  pad: { targets: 'disabled label center-disabled', aggregates: 'disabled center-disabled' },
  readout: { targets: 'value label variant suffix prefix', defaultTarget: 'value' },
  palette: { targets: 'value label disabled custom-color', defaultTarget: 'value', join: true, aggregates: 'disabled' },
  meter: { targets: 'value peak label', defaultTarget: 'value' },
  image: { targets: 'src alt label', defaultTarget: 'src' },
  icon: { targets: 'name family style alt label tone', defaultTarget: 'name' },
  qrcode: { targets: 'value help label', defaultTarget: 'value' },
  'status-indicator': { targets: 'value label', defaultTarget: 'value' },
  status: { targets: 'value state level message label', defaultTarget: 'value' },
  text: { targets: 'value', defaultTarget: 'value' }, title: { targets: 'value', defaultTarget: 'value' },
  markdown: { targets: 'value', defaultTarget: 'value' }, clock: { targets: 'value', defaultTarget: 'value' },
  'host-icon': { targets: 'host icon-host href title alt', defaultTarget: 'host' }
};

function uniqueSorted(values: string[]) { return [...new Set(values)].sort(); }

function bindingUseKey(use: BindingUse) {
  return JSON.stringify('action' in use ? [use.action, use.phase] : [use.signal, use.target, use.path, use.mode]);
}

function controlActions(contract: ComponentContract, element: HTMLElement): ActionBinding[] {
  const get = (name: string) => element.getAttribute(name);
  if (contract.directionalActions) {
    const { modeAttribute, modes, defaultMode, directions: allDirections, action, actions } = contract.directionalActions;
    const phases = modes[get(modeAttribute) ?? ''] ?? modes[defaultMode] ?? [];
    const directions = allDirections.filter(({ availability }) => {
      if (!availability) return true;
      const mode = get(availability.attribute) ?? '';
      return !availability.excludedValues.includes(mode)
        && (availability.includedValues.includes(mode) || availability.anyAttributes.some((attribute) => get(attribute)));
    });
    return phases.flatMap((defaultPhase) => {
      const specific = directions.map((direction) => parseActionBindings({
        action: get(direction.action), actions: get(direction.actions), defaultPhase
      }));
      // Select the fallback before filtering by phase. Count its authored uses once.
      if (!specific.length || specific.some((bindings) => !bindings.length)) {
        specific.push(parseActionBindings({ action: get(action), actions: get(actions), defaultPhase }));
      }
      return actionBindingsForPhase(specific.flat(), defaultPhase);
    });
  }
  const action = contract.actionBindings.find(({ attribute }) => attribute === 'action');
  const actions = contract.actionBindings.find(({ attribute }) => attribute === 'actions');
  const actionList = action ?? actions;
  const aliases = contract.actionBindings.flatMap((binding) => {
    if (!['action-on', 'action-off'].includes(binding.attribute)) return [];
    return [{ action: get(binding.attribute), phase: binding.defaultPhase ?? binding.phases[0] ?? 'click' }];
  });
  const parse = (defaultPhase: string) => parseActionBindings({
    action: action ? get('action') : null,
    actions: actions ? get('actions') : null,
    join: contract.actionBindings.some(({ attribute }) => attribute === 'join') ? get('join') : null,
    defaultPhase,
    aliases
  });
  const bound = contract.actionContexts ? contract.actionContexts.flatMap((context) => {
    for (const flag of [context.when, context.alsoWhen]) {
      if (flag && !flag.values.includes(get(flag.attribute) ?? '')) return [];
    }
    if (context.requiresAny && !context.requiresAny.some((name) => element.hasAttribute(name))) return [];
    if (context.excludesAny?.some((name) => element.hasAttribute(name))) return [];
    return parse(context.defaultPhase).filter(({ phase }) => context.phases.includes(phase));
  }) : parse(actionList?.defaultPhase ?? actionList?.phases[0] ?? 'click');
  const matches = (flag: NonNullable<ComponentContract['actionGuards']>[number]['when']) => {
    if (!flag) return false;
    const value = get(flag.attribute) ?? contract.attributes.find(({ name }) => name === flag.attribute)?.defaultValue;
    return value !== undefined && flag.values.includes(flag.normalize === 'trim-lowercase' ? value.trim().toLowerCase() : value);
  };
  const guarded = bound.filter(({ phase }) => (contract.actionGuards ?? []).every((guard) => {
    if (guard.phases && !guard.phases.includes(phase)) return true;
    if (guard.when && !matches(guard.when) || matches(guard.notWhen)) return false;
    if (guard.nonEmpty?.some((name) => !get(name)) || guard.requiresAll?.some((name) => !element.hasAttribute(name)) || guard.excludesAny?.some((name) => element.hasAttribute(name))) return false;
    if (guard.strictBindings) {
      const defaultPhase = actionList?.defaultPhase ?? phase;
      if (contract.composition?.requiredParent && element.parentElement?.localName !== contract.composition.requiredParent) return false;
      return isStrictActionBindingList(get('action'), defaultPhase) && isStrictActionBindingList(get('actions'), defaultPhase)
        && bound.every((point) => actionList?.phases.includes(point.phase));
    }
    return true;
  }));
  return [...new Map(guarded.map((point) => [bindingUseKey(point), point])).values()];
}

function pointsInMarkup(markup: string) {
  const actions: ActionBinding[] = [];
  const signals: SignalBinding[] = [];
  const elements = new Map(componentContractDocument('1.2.3').elements.map((element) => [element.name, element]));
  const template = document.createElement('template');
  template.innerHTML = markup;
  for (const element of template.content.querySelectorAll<HTMLElement>('*')) {
    const get = (name: string) => element.getAttribute(name);
    const contract = elements.get(element.localName);
    if (contract) {
      const actionBindings = controlActions(contract, element);
      // An explicit action with an unsupported phase still suppresses the join fallback.
      const supportedPhases = new Set(contract.actionBindings.flatMap((binding) => binding.phases));
      const owners = elements.get(element.parentElement?.localName ?? '')?.ownedChildActions ?? [];
      const childOwned = owners.filter((owner) => owner.tag === contract.name && (!owner.mode || owner.mode.values.includes(element.parentElement?.getAttribute(owner.mode.attribute) ?? ''))).flatMap((owner) => owner.phases);
      actions.push(...actionBindings.filter((binding) => supportedPhases.has(binding.phase) && !childOwned.includes(binding.phase)));

      const consumed = contract.signalBindings.flatMap(({ attribute, defaultTarget, targets }) => {
        const supportedTargets = new Set(targets.map(({ name }) => name));
        // Visibility is handled by the separate bootstrap below. Other targets
        // without an aggregator still receive a consumed any/all input as usual.
        return parseSignalBindings(get(attribute), null, defaultTarget).filter(({ target, mode }) =>
          target !== 'visibility' && supportedTargets.has(target) && (target !== 'options' || mode === 'last'));
      });
      signals.push(...new Map(consumed.map((point) => [bindingUseKey({ ...point, path: point.path ?? [] }), point])).values());
    }
    signals.push(...[
      ...parseSignalBindings(get('visibility'), null, 'visibility'),
      ...parseSignalBindings(get('signal'), get('signals'))
    ].filter((binding) => binding.target === 'visibility'));
    if (contract?.attributes.some(({ signalReference }) => signalReference?.kind === 'confirmation') && shouldConfirm(element)) {
      const { mode, codeSignal } = confirmRequestFromAttributes(element);
      if (mode === 'code' && codeSignal) signals.push({ signal: codeSignal, target: 'confirmation', mode: 'last' });
    }
  }
  return {
    actions: uniqueSorted(actions.map(({ action }) => action)),
    signals: uniqueSorted(signals.map(({ signal }) => signal)),
    uses: [...actions, ...signals.map(({ path, ...binding }) => ({ ...binding, path: path ?? [] }))]
  };
}

function requireElement<T extends Element = HTMLElement>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector} from runtime fixture`);
  return element;
}

function click(selector: string) {
  requireElement(selector).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  return flush();
}

function pointer(target: EventTarget, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
  return flush();
}

async function withRuntimeFixture(fragment: string, check: (calls: Array<[string, unknown]>, emit: (alias: string, arg: unknown) => void) => Promise<void>) {
  const fixtures = JSON.parse(await readFile(resolve(process.cwd(), 'test/fixtures/mk3-bindings.json'), 'utf8')) as BindingFixture[];
  const fixture = fixtures.find(({ html }) => html.includes(fragment));
  if (!fixture) throw new Error(`No shared fixture contains ${fragment}`);
  const calls: Array<[string, unknown]> = [];
  const subscriptions = new Set<(state: NodelControlSignalState) => void>();
  const restore = installControlRuntime({
    async callAction(name, payload) { calls.push([name, payload]); },
    subscribeSignals(_element, listener) {
      subscriptions.add(listener);
      return { dispose() { subscriptions.delete(listener); } };
    }
  });
  try {
    document.body.innerHTML = fixture.html;
    await flush();
    let seq = 0;
    await check(calls, (alias, arg) => {
      const state: NodelControlSignalState = { loading: false, connected: true, error: '', entries: [{ seq: ++seq, alias, arg, source: 'local', type: 'event' }] };
      for (const subscription of [...subscriptions]) subscription(state);
    });
  } finally {
    document.body.replaceChildren();
    restore();
  }
}

describe('Mk3 binding metadata', () => {
  it('preserves legacy stepper references while covering every emitted value phase', () => {
    const document = componentContractDocument('1.2.3');
    const stepper = document.elements.find((element) => element.name === 'nodel-stepper');
    const rule = { kind: 'number', min: 'min', max: 'max', step: 'step', argType: 'arg-type', argTypes: ['number', 'string', 'json'] };
    expect(stepper?.actionBindings.map(({ payloads }) => payloads)).toEqual([
      { live: rule, commit: rule, increase: rule, decrease: rule },
      { live: rule, commit: rule, increase: rule, decrease: rule },
      { commit: rule }
    ]);
    expect(stepper?.signalBindings.find((binding) => binding.attribute === 'signal')?.targets.find((target) => target.name === 'value')?.payload)
      .toEqual({ kind: 'number', min: 'min', max: 'max', step: 'step' });
    expect(stepper?.signalBindings.find((binding) => binding.attribute === 'signals')?.targets.find((target) => target.name === 'value')?.payload)
      .toEqual({ kind: 'number', min: 'min', max: 'max', step: 'step' });
    expect(stepper?.signalBindings.find((binding) => binding.attribute === 'join')?.targets.find((target) => target.name === 'value')?.payload)
      .toEqual({ kind: 'number', min: 'min', max: 'max', step: 'step' });
    expect(document.commonAttributes.find((attribute) => attribute.name === 'visibility')?.signalReference).toEqual({ kind: 'visibility', bindingAttributes: ['signal', 'signals'], payload: { kind: 'ambiguous', reason: 'visibility-values' } });
    expect(document.elements.find((element) => element.name === 'nodel-stepper')?.attributes.find((attribute) => attribute.name === 'confirm-code-signal')?.signalReference)
      .toMatchObject({ kind: 'confirmation', defaultAlias: 'ConfirmCode', payload: { kind: 'ambiguous', reason: 'confirmation-code-scalar' } });
    expect(validateComponentContract(document)).toEqual([]);
  });

  it('validates serialized metadata with both strict validators', async () => {
    const document = componentContractDocument('1.2.3');
    const source = `${JSON.stringify(document)}\n`;
    expect(validateComponentContractArtifact(source, '1.2.3')).toMatchObject({ schemaVersion: 1 });
    const invalid = structuredClone(document);
    const stepper = invalid.elements.find((element) => element.name === 'nodel-stepper');
    const firstAction = stepper?.actionBindings[0];
    if (!firstAction) throw new Error('Missing stepper action metadata');
    firstAction.payloads = { ...firstAction.payloads, boost: { kind: 'number', min: 'min', max: 'max', step: 'step' } };
    expect(validateComponentContract(invalid).join('\n')).toContain('payloads.boost: absent phase');
    expect(() => { validateComponentContractArtifact(JSON.stringify(invalid), '1.2.3'); }).toThrow(/absent from phases/);
    const invalidSignal = structuredClone(document);
    const valueTarget = invalidSignal.elements.find((element) => element.name === 'nodel-stepper')?.signalBindings.find((binding) => binding.attribute === 'signal')?.targets.find((target) => target.name === 'value');
    if (!valueTarget?.payload || valueTarget.payload.kind !== 'number') throw new Error('Missing stepper signal payload metadata');
    valueTarget.payload = { ...valueTarget.payload, argType: 'arg-type' };
    expect(validateComponentContract(invalidSignal).join('\n')).toContain('argType: only valid for action payloads');
    expect(() => { validateComponentContractArtifact(JSON.stringify(invalidSignal), '1.2.3'); }).toThrow(/invalid keys/);
  });

  it('keeps payload and signal-reference validation in parity for malformed values and attribute types', () => {
    const makeInvalid = (mutate: (document: ReturnType<typeof componentContractDocument>) => void) => {
      const document = structuredClone(componentContractDocument('1.2.3'));
      mutate(document);
      return document;
    };
    const invalidDocuments = [
      makeInvalid((document) => { (document.commonAttributes.find((attribute) => attribute.name === 'visibility') as any).signalReference = null; }),
      makeInvalid((document) => { const stepper = document.elements.find((element) => element.name === 'nodel-stepper'); (stepper?.actionBindings[0] as any).payloads = null; }),
      makeInvalid((document) => { (document.elements.find((element) => element.name === 'nodel-stepper')?.attributes.find((attribute) => attribute.name === 'confirm-code-signal') as any).signalReference.defaultAlias = '  '; }),
      makeInvalid((document) => { const stepper = document.elements.find((element) => element.name === 'nodel-stepper'); if (stepper) stepper.actionBindings[0]!.payloads = { commit: { kind: 'number', min: 'arg-type', max: 'max', step: 'step', argType: 'arg-type' } }; }),
      makeInvalid((document) => { const stepper = document.elements.find((element) => element.name === 'nodel-stepper'); if (stepper) stepper.signalBindings[0]!.targets[0]!.payload = null as any; })
      ,makeInvalid((document) => { const segmented = document.elements.find((element) => element.name === 'nodel-segmented'); if (segmented) segmented.actionBindings[0]!.payloads = { select: { kind: 'choice', source: 'children', open: 'no' as any } }; })
      ,makeInvalid((document) => { const segmented = document.elements.find((element) => element.name === 'nodel-segmented'); if (segmented) segmented.actionBindings[0]!.payloads = { select: { kind: 'argument', attribute: 'missing' } }; })
    ];
    for (const invalid of invalidDocuments) {
      expect(validateComponentContract(invalid).length).toBeGreaterThan(0);
      expect(() => { validateComponentContractArtifact(JSON.stringify(invalid), '1.2.3'); }).toThrow(/Component contract/);
    }
  });

  it('rejects malformed conditions, choices, and dispatch metadata in both validators', () => {
    const cases: Array<[string, (definition: ComponentContract) => void]> = [
      ['nodel-readout', (element) => {
        const value = element.signalBindings[0]!.targets[0]!;
        value.payload = { kind: 'conditional', when: { attribute: 'min', values: ['number'] }, then: { kind: 'argument', attribute: 'value' }, otherwise: { kind: 'boolean' } };
      }],
      ['nodel-fader', (element) => {
        element.actionBindings[0]!.payloads!.commit = { kind: 'number', min: 'min', max: 'max', argTypes: ['number'], rangeDefaults: { attribute: 'unit', values: { db: { min: 5, max: 2 } }, fallback: { min: 0, max: 100 } } };
      }],
      ['nodel-select', (element) => {
        element.actionBindings[0]!.payloads!.select = { kind: 'choice', source: 'children', open: false, childTag: 'nodel-button', valueAttribute: 'missing-child-attribute', dynamicTarget: 'missing' };
      }],
      ['nodel-palette', (element) => { element.ownedChildActions = [{ tag: 'nodel-button', phases: ['activate'] }]; }],
      ['nodel-palette', (element) => { element.actionContexts = [{ defaultPhase: 'commit', phases: ['activate'] }]; }],
      ['nodel-pad', (element) => { element.directionalActions!.modes.momentary = ['unsupported']; }],
      ['nodel-toggle', (element) => {
        element.actionBindings[0]!.payloads!.toggle = { kind: 'argument', attribute: 'on-arg', alternatives: [{ attribute: 'on-arg' }] };
      }]
    ];
    for (const [name, mutate] of cases) {
      const document = structuredClone(componentContractDocument('1.2.3'));
      mutate(document.elements.find((element) => element.name === name)!);
      expect(validateComponentContract(document), name).not.toEqual([]);
      expect(() => { validateComponentContractArtifact(JSON.stringify(document), '1.2.3'); }, name).toThrow(/Component contract/);
    }
  });

  it('rejects whitespace phases, empty defaults, non-option sources and out-of-scope signal rule references in both validators', () => {
    const cases: Array<[(document: ReturnType<typeof componentContractDocument>) => void, RegExp]> = [
      [(document) => { document.elements.find(({ name }) => name === 'nodel-page')!.actionBindings[0]!.phases.push('  '); }, /phases/],
      [(document) => { document.elements.find(({ name }) => name === 'nodel-icon')!.signalBindings[0]!.defaultTarget = ''; }, /defaultTarget/],
      [(document) => {
        const select = document.elements.find(({ name }) => name === 'nodel-select')!;
        const choice = select.actionBindings[0]!.payloads!.select!;
        if (choice.kind !== 'choice') throw new Error('Expected choice metadata');
        select.actionBindings[0]!.payloads!.select = { ...choice, dynamicTarget: 'label' };
      }, /dynamicTarget/],
      [(document) => {
        const select = document.elements.find(({ name }) => name === 'nodel-select')!;
        select.signalBindings.find(({ attribute }) => attribute === 'options-signal')!.defaultTarget = 'label';
      }, /optionsAttribute/],
      [(document) => {
        document.commonAttributes.find(({ name }) => name === 'visibility')!.signalReference!.payload = { kind: 'number', min: 'missing-min', max: 'missing-max' };
      }, /signalReference.payload/],
      [(document) => {
        document.elements.find(({ name }) => name === 'nodel-stepper')!.actionGuards = [{ phases: ['live'], notWhen: { attribute: 'min', values: ['off'] } }];
      }, /actionGuards.notWhen/]
    ];
    for (const [mutate, message] of cases) {
      const document = structuredClone(componentContractDocument('1.2.3'));
      mutate(document);
      expect(validateComponentContract(document).join('\n')).toMatch(message);
      expect(() => { validateComponentContractArtifact(JSON.stringify(document), '1.2.3'); }).toThrow(message);
    }
  });

  it('classifies payload and signal-reference metadata additions as additive and removals or changes as breaking', () => {
    const before = structuredClone(componentContractDocument('1.2.3'));
    const beforeStepper = before.elements.find((element) => element.name === 'nodel-stepper')!;
    delete beforeStepper.actionBindings.find((binding) => binding.attribute === 'join')!.payloads;
    delete beforeStepper.signalBindings.find((binding) => binding.attribute === 'join')!.targets.find((target) => target.name === 'value')!.payload;
    delete before.commonAttributes.find((attribute) => attribute.name === 'visibility')!.signalReference;
    const added = structuredClone(before);
    const addedStepper = added.elements.find((element) => element.name === 'nodel-stepper');
    if (!addedStepper) throw new Error('Missing stepper contract');
    addedStepper.actionBindings.find((binding) => binding.attribute === 'join')!.payloads = { commit: { kind: 'number', min: 'min', max: 'max', step: 'step', argType: 'arg-type' } };
    addedStepper.signalBindings.find((binding) => binding.attribute === 'join')!.targets.find((target) => target.name === 'value')!.payload = { kind: 'number', min: 'min', max: 'max', step: 'step' };
    added.commonAttributes.find((attribute) => attribute.name === 'visibility')!.signalReference = { kind: 'visibility' };
    const additions = diffComponentContracts(before, added);
    expect(additions.additive).toEqual(expect.arrayContaining([
      'elements.nodel-stepper.actionBindings.join.payloads.commit: added',
      'elements.nodel-stepper.signalBindings.join.targets.value.payload: added'
    ]));
    expect(additions.additive).toContain('commonAttributes.visibility.signalReference: added');

    const removed = structuredClone(added);
    const removedStepper = removed.elements.find((element) => element.name === 'nodel-stepper')!;
    delete removedStepper.actionBindings.find((binding) => binding.attribute === 'join')!.payloads;
    delete removedStepper.signalBindings.find((binding) => binding.attribute === 'join')!.targets.find((target) => target.name === 'value')!.payload;
    delete removed.commonAttributes.find((attribute) => attribute.name === 'visibility')!.signalReference;
    const removals = diffComponentContracts(added, removed);
    expect(removals.breaking).toEqual(expect.arrayContaining([
      'elements.nodel-stepper.actionBindings.join.payloads.commit: removed',
      'elements.nodel-stepper.signalBindings.join.targets.value.payload: removed',
      'commonAttributes.visibility.signalReference: removed'
    ]));
    const changed = structuredClone(added);
    changed.elements.find((element) => element.name === 'nodel-stepper')!.actionBindings.find((binding) => binding.attribute === 'join')!.payloads!.commit = { kind: 'number', min: 'value', max: 'max', step: 'step' };
    changed.elements.find((element) => element.name === 'nodel-stepper')!.signalBindings.find((binding) => binding.attribute === 'join')!.targets.find((target) => target.name === 'value')!.payload = { kind: 'number', min: 'min', max: 'max', step: 'precision' };
    changed.elements.find((element) => element.name === 'nodel-stepper')!.attributes.find((attribute) => attribute.name === 'confirm-code-signal')!.signalReference = { kind: 'confirmation', defaultAlias: 'VerifyCode' };
    expect(diffComponentContracts(added, changed).breaking).toEqual(expect.arrayContaining([
      'elements.nodel-stepper.actionBindings.join.payloads.commit: changed',
      'elements.nodel-stepper.signalBindings.join.targets.value.payload: changed',
      'elements.nodel-stepper.attributes.confirm-code-signal.signalReference: changed'
    ]));
  });

  it('ignores key order within payloads and signal references', () => {
    const before = componentContractDocument('1.2.3');
    const after = structuredClone(before);
    const stepper = after.elements.find((element) => element.name === 'nodel-stepper')!;
    const binding = stepper.actionBindings.find(({ attribute }) => attribute === 'action')!;
    binding.payloads = { ...binding.payloads, commit: { argTypes: ['number', 'string', 'json'], argType: 'arg-type', step: 'step', max: 'max', min: 'min', kind: 'number' } };
    stepper.signalBindings.find((binding) => binding.attribute === 'signal')!.targets.find((target) => target.name === 'value')!.payload = { step: 'step', max: 'max', min: 'min', kind: 'number' };
    stepper.attributes.find((attribute) => attribute.name === 'confirm-code-signal')!.signalReference = { payload: { reason: 'confirmation-code-scalar', kind: 'ambiguous' }, defaultAlias: 'ConfirmCode', kind: 'confirmation' };
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
    expect(diffComponentContracts(before, after)).toEqual({ additive: [], breaking: [], informational: [], operational: [] });
  });

  it('matches confirmation reference defaults to the runtime activation and code-mode rules', () => {
    const values = new Map<string, string>();
    const element = {
      hasAttribute: (name: string) => values.has(name),
      getAttribute: (name: string) => values.get(name) ?? null,
      setAttribute: (name: string, value: string) => values.set(name, value)
    } as unknown as HTMLElement;
    expect(shouldConfirm(element)).toBe(false);
    expect(confirmRequestFromAttributes(element).codeSignal).toBeUndefined();
    element.setAttribute('confirm', 'Proceed?');
    expect(shouldConfirm(element)).toBe(true);
    expect(confirmRequestFromAttributes(element).mode).toBe('standard');
    expect(confirmRequestFromAttributes(element).codeSignal).toBeUndefined();
    element.setAttribute('confirm-mode', 'code');
    expect(confirmRequestFromAttributes(element).codeSignal).toBe('ConfirmCode');
    element.setAttribute('confirm-code-signal', 'LocalPin');
    expect(confirmRequestFromAttributes(element).codeSignal).toBe('LocalPin');
  });

  it('covers authored public binding attributes and classifies their phases and targets', () => {
    const document = componentContractDocument('1.2.3');
    const publicElements = document.elements.filter((candidate) => candidate.audience !== 'internal');
    expect(publicElements.map(({ name }) => name).sort()).toEqual(uniqueSorted([
      ...Object.keys(actionInventory), ...Object.keys(signalInventory), ...layoutOnly.split(' '), ...coreOnly.split(' ')
    ].map((name) => `nodel-${name}`)));
    for (const element of publicElements) {
      const name = element.name.slice('nodel-'.length);
      // Start from public attribute declarations, so a missing binding entry cannot disappear from the check.
      const attributeNames = element.attributes.map(({ name }) => name);
      expect(element.actionBindings.map(({ attribute }) => attribute).sort(), `${element.name} action binding attributes`)
        .toEqual(attributeNames.filter((name) => actionAttribute.test(name)).sort());
      expect(element.signalBindings.map(({ attribute }) => attribute).sort(), `${element.name} signal binding attributes`)
        .toEqual(attributeNames.filter((name) => signalAttribute.test(name)).sort());
      const action = actionInventory[name];
      const { phases = '', defaultPhase, join, aliases = {}, directional } = action ?? {};
      const expectedActions = action ? [
        ...['action', 'actions', ...(directional ? ['up', 'down', 'left', 'right', 'center'].flatMap((direction) => [`${direction}-action`, `${direction}-actions`]) : [])].map((attribute) => [attribute, phases, defaultPhase]),
        ...(join ? [['join', join, join.includes(' ') ? undefined : join]] : []),
        ...Object.entries(aliases).map(([attribute, phase]) => [attribute, phase, phase])
      ] : [];
      expect(element.actionBindings.map((binding) => [binding.attribute, binding.phases.join(' '), binding.defaultPhase]).sort(), `${name} phases/defaults`).toEqual(expectedActions.sort());
      for (const binding of element.actionBindings) expect(Object.keys(binding.payloads ?? {}).sort(), `${name}.${binding.attribute} payload coverage`).toEqual([...binding.phases].sort());

      const signal = signalInventory[name];
      const expectedSignals = signal ? [
        ['signal', signal.defaultTarget, signal.targets], ['signals', signal.defaultTarget, `${signal.targets} visibility`],
        ...(signal.join ? [['join', signal.defaultTarget, signal.targets]] : []), ...(signal.options ? [['options-signal', 'options', signal.targets]] : [])
      ] : [];
      expect(element.signalBindings.map((binding) => [binding.attribute, binding.defaultTarget, binding.targets.map(({ name }) => name).join(' ')]).sort(), `${name} targets/defaults`).toEqual(expectedSignals.sort());
      for (const binding of element.signalBindings) for (const target of binding.targets) {
        expect(target.payload, `${name}.${binding.attribute}.${target.name}`).toBeDefined();
        const aggregated = target.name === 'visibility' || signal?.aggregates?.split(' ').includes(target.name);
        expect(target.aggregations, `${name}.${binding.attribute}.${target.name} aggregation`).toEqual(aggregated ? ['any', 'all'] : []);
      }
    }
    // Common signals/visibility both subscribe through the visibility bootstrap without a schema.
    expect(document.commonAttributes.filter(({ valueType }) => valueType === 'binding').map(({ name }) => name).sort()).toEqual(['signals', 'visibility']);
    const referencePaths = [
      ...document.commonAttributes.filter((attribute) => attribute.signalReference).map((attribute) => `common.${attribute.name}`),
      ...document.elements.filter((element) => element.audience !== 'internal').flatMap((element) => element.attributes.filter((attribute) => attribute.signalReference).map((attribute) => `${element.name}.${attribute.name}`))
    ].sort();
    expect(referencePaths).toEqual([
      'common.visibility',
      ...['nodel-button', 'nodel-fader', 'nodel-pad', 'nodel-palette', 'nodel-segmented', 'nodel-select', 'nodel-shortcut', 'nodel-stepper', 'nodel-toggle'].map((name) => `${name}.confirm-code-signal`)
    ].sort());
  });

  it('keeps the shared recipe schema inventory complete and independently classified', async () => {
    const fixtures = JSON.parse(await readFile(resolve(process.cwd(), 'test/fixtures/mk3-bindings.json'), 'utf8')) as BindingFixture[];
    expect(fixtures.some(({ html }) => /<nodel-(?:row|column|group)\b/.test(html))).toBe(true);
    for (const fixture of fixtures) {
      if (!fixture.expectedSchemas || !fixture.absenceReasons) continue;
      for (const direction of ['actions', 'signals'] as const) {
        const schemaNames = Object.keys(fixture.expectedSchemas[direction]).sort();
        const declaredNames = direction === 'actions' ? fixture.actions : fixture.signals;
        expect(schemaNames, `${direction} schemas for ${fixture.html}`).toEqual([...declaredNames].sort());
        for (const schema of Object.values(fixture.expectedSchemas[direction])) {
          if (schema !== null) expect(schema).toEqual(expect.objectContaining({ type: expect.stringMatching(/^(?:number|string|boolean|object|array|null)$/) }));
        }
        const absent = schemaNames.filter((name) => fixture.expectedSchemas?.[direction][name] === null).sort();
        expect(Object.keys(fixture.absenceReasons[direction]).sort(), `${direction} absence reasons for ${fixture.html}`).toEqual(absent);
        expect(Object.values(fixture.absenceReasons[direction]).every((reason) => reason.trim().length > 0)).toBe(true);
      }
    }
    const contract = componentContractDocument('1.2.3');
    expect(contract.elements.find(({ name }) => name === 'nodel-segmented')?.actionBindings.find(({ attribute }) => attribute === 'action')?.payloads?.select)
      .toMatchObject({ kind: 'choice', source: 'children', open: false, childTag: 'nodel-button', textFallback: 'static-unless-bound', dynamicTarget: 'options' });
    expect(contract.elements.find(({ name }) => name === 'nodel-select')?.signalBindings.find(({ attribute }) => attribute === 'options-signal')?.targets.find(({ name }) => name === 'options')?.payload)
      .toEqual({ kind: 'structured', valueType: 'array' });
  });

  it('matches the shared conformance fixture using the browser binding parsers', async () => {
    const fixtures = JSON.parse(await readFile(resolve(process.cwd(), 'test/fixtures/mk3-bindings.json'), 'utf8')) as BindingFixture[];
    for (const fixture of fixtures) {
      const { actions, signals, uses } = pointsInMarkup(fixture.html);
      expect({ actions, signals }, fixture.html).toEqual({ actions: uniqueSorted(fixture.actions), signals: uniqueSorted(fixture.signals) });
      if (fixture.uses) {
        const byUse = (left: BindingUse, right: BindingUse) => bindingUseKey(left).localeCompare(bindingUseKey(right));
        expect(uses.sort(byUse), fixture.html).toEqual([...fixture.uses].sort(byUse));
      }
      expect(fixture.actions.length).toBe(uniqueSorted(fixture.actions).length);
      expect(fixture.signals.length).toBe(uniqueSorted(fixture.signals).length);
      expect(fixture.actions).not.toContain('');
      expect(fixture.signals).not.toContain('');
      expect(fixture.actions.every((name) => name === name.trim())).toBe(true);
      expect(fixture.signals.every((name) => name === name.trim())).toBe(true);
      const normalized = (names: string[]) => names.map((name) => name.toLowerCase().replace(/\s+/g, ''));
      expect(uniqueSorted(normalized(fixture.actions)).length).toBe(fixture.actions.length);
      expect(uniqueSorted(normalized(fixture.signals)).length).toBe(fixture.signals.length);
    }
    expect(parseActionBindings({ action: 'Facility:Zone:SetTarget:commit', defaultPhase: 'click' })).toEqual([{ action: 'Facility:Zone:SetTarget', phase: 'commit' }]);
    expect(parseActionBindings({ action: '  ', join: 'Fallback', defaultPhase: 'commit', aliases: [{ action: '  ', phase: 'press' }] }))
      .toEqual([{ action: 'Fallback', phase: 'commit' }]);
    expect(parseSignalBindings('Device Status.RoomTemp:value', 'Panel:active(any),Panel:disabled(all)'))
      .toEqual([
        { signal: 'Device Status', path: ['RoomTemp'], target: 'value', mode: 'last' },
        { signal: 'Panel', target: 'active', mode: 'any' },
        { signal: 'Panel', target: 'disabled', mode: 'all' }
      ]);
    expect(parseSignalBindings('Device\\.Name.State', null, 'visibility'))
      .toEqual([{ signal: 'Device.Name', path: ['State'], target: 'visibility', mode: 'last' }]);
    expect(parseSignalBindings(null, null, 'active', 'IgnoredJoin')).toEqual([{ signal: 'IgnoredJoin', target: 'active', mode: 'last' }]);
  });

  it('dispatches the shared choice fixture without consuming the child press, release, or signal', async () => {
    await withRuntimeFixture('KeepPress:press', async (calls, emit) => {
      const child = requireElement('nodel-select nodel-button');
      emit('ChildState', 'never'); // button active matches its own arg, not the parent option value
      expect(child.hasAttribute('active')).toBe(true);
      await click('.nodel-select-trigger');
      const button = requireElement('nodel-select nodel-button button');
      button.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      await flush();
      document.dispatchEvent(new Event('pointerup', { bubbles: true }));
      await flush();
      await click('nodel-select nodel-button button');
      expect(calls).toEqual([['KeepPress', { arg: 'never' }], ['KeepRelease', { arg: 'never' }], ['Static', { arg: 'x' }]]);
      await click('.nodel-select-trigger');
      await click('nodel-select nodel-button button');
      expect(calls.at(-1)).toEqual(['Static', { arg: '' }]);
      await click('nodel-palette nodel-button button');
      expect(calls.at(-1)).toEqual(['Swatch', { arg: 'rgb(255, 0, 0)' }]);
      const picker = requireElement<HTMLInputElement>('nodel-palette input[type="color"]');
      picker.value = '#00ff00';
      picker.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      expect(calls.at(-1)).toEqual(['CustomLive', { arg: 'rgb(0, 255, 0)' }]);
      await click('.nodel-palette-custom-button');
      expect(calls.at(-1)).toEqual(['CustomCommit', { arg: 'rgb(0, 255, 0)' }]);
    });
  });

  it('keeps absent and explicit runtime arguments distinct in the shared command fixture', async () => {
    await withRuntimeFixture('Mixed:toggle', async (calls, emit) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }));
      await flush();
      await requireElement<NodelPage>('nodel-page').activate();
      await click('nodel-button[action="Empty"] button');
      await click('nodel-button[action="Missing"] button');
      await click('nodel-toggle button');
      emit('Partial', 'partially-on');
      expect(requireElement('nodel-toggle button').getAttribute('aria-checked')).toBe('mixed');
      await click('nodel-toggle button');
      expect(calls).toEqual([
        ['False', { arg: false }], ['Null', { arg: null }], ['Empty', { arg: '' }], ['Missing', {}],
        ['Mixed', { arg: 0 }], ['On', { arg: 0 }], ['Mixed', { arg: false }], ['Off', { arg: false }]
      ]);
    });
  });

  it('keeps numeric readout formatting and the stepper keyboard grid independent', async () => {
    await withRuntimeFixture('BadGrid', async (calls, emit) => {
      const stepper = requireElement('nodel-stepper');
      stepper.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      await flush();
      stepper.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await flush();
      expect(calls).toEqual([['Up', { arg: 16.5 }], ['Down', { arg: 16 }]]);
      emit('Caption', 'not numeric');
      emit('Ring', 144.5);
      emit('Peak', -12.5);
      expect(requireElement('nodel-readout[type="text"] .nodel-readout-value').textContent).toBe('not numeric');
      expect(requireElement('nodel-readout[type="number"] .nodel-readout-value').textContent).toBe('144.5');
      expect(requireElement('nodel-meter').getAttribute('data-explicit-peak')).toBe('-12.5');
    });
  });

  it('does not infer a single payload type for direct status state aliases', async () => {
    const statusContract = componentContractDocument('1.2.3').elements.find(({ name }) => name === 'nodel-status');
    expect(statusContract?.signalBindings.map(({ attribute, targets }) => [attribute, targets.find(({ name }) => name === 'state')?.payload])).toEqual([
      ['signal', { kind: 'ambiguous', reason: 'status-state-aliases' }],
      ['signals', { kind: 'ambiguous', reason: 'status-state-aliases' }]
    ]);
    await withRuntimeFixture('StatusState:state', async (_calls, emit) => {
      const status = requireElement('nodel-status');
      for (const [arg, expectedState] of [['warning', 'warning'], [1, 'success'], [0, 'muted'], [true, 'success'], [false, 'muted']] as const) {
        emit('StatusState', arg);
        expect(status.dataset.state).toBe(expectedState);
      }
    });
  });

  it('consumes explicit join and options-signal targets using their actual controller', async () => {
    await withRuntimeFixture('Lock:disabled(any)', async (calls, emit) => {
      const button = requireElement<HTMLButtonElement>('nodel-button[join] button');
      expect(button.disabled).toBe(false);
      emit('Lock', true);
      expect(button.disabled).toBe(true);
      emit('Lock', false);
      expect(button.disabled).toBe(false);
      emit('Caption', 'Choose input');
      expect(requireElement('nodel-select').getAttribute('label')).toBe('Choose input');
      expect(requireElement('nodel-select').getAttribute('data-options-state')).toBe('static');
      await click('nodel-button[join] button');
      expect(calls).toEqual([['Lock:disabled(any)', {}]]);
    });
  });

  it('exercises live dispatch guards and strict shortcut eligibility', async () => {
    await withRuntimeFixture('OffLive:live', async (calls) => {
      const confirm = (event: Event) => {
        event.preventDefault();
        (event as CustomEvent<NodelConfirmDetail>).detail.resolve(true);
      };
      document.addEventListener(NODEL_CONFIRM, confirm);
      try {
        for (const key of ['F3', 'F4', ' ']) window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        await flush();
        const fader = requireElement('.nodel-fader-nudge-up');
        await pointer(fader, 'pointerdown');
        await pointer(fader, 'pointerup');
        await pointer(requireElement('nodel-stepper[confirm] .nodel-stepper-increase'), 'pointerdown');
        await pointer(document, 'pointerup');
        await pointer(requireElement('nodel-stepper[repeat="off"] .nodel-stepper-increase'), 'pointerdown');
        await pointer(document, 'pointerup');
        expect(calls).toEqual([['SpaceKey', { arg: 'valid' }], ['FaderCommit', { arg: 1 }], ['StepperCommit', { arg: 1 }], ['OffCommit', { arg: 1 }]]);
      } finally {
        document.removeEventListener(NODEL_CONFIRM, confirm);
      }
    });
  });

  it('uses signal-driven fallback text but an explicit option value wins', async () => {
    await withRuntimeFixture('FromLiveLabel', async (calls, emit) => {
      emit('ButtonCaption', 'label update');
      emit('Descendant', 'descendant update');
      emit('ExplicitCaption', 'unused update');
      for (const name of ['FromLiveLabel', 'FromDescendant', 'ExplicitIgnoresLabel']) await click(`nodel-segmented[action="${name}"] nodel-button button`);
      expect(calls.map(([name]) => name)).toEqual(['FromLiveLabel', 'FromDescendant', 'ExplicitIgnoresLabel']);
      expect(calls[0]?.[1]).toEqual({ arg: expect.stringContaining('label update') });
      expect(calls[1]?.[1]).toEqual({ arg: 'descendant update' });
      expect(calls[2]?.[1]).toEqual({ arg: 'fixed' });
    });
    await withRuntimeFixture('Image:src', async (_calls, emit) => {
      emit('Image', 123);
      const image = requireElement('nodel-image');
      expect(image.getAttribute('src')).toBe('123');
      expect(image.getAttribute('data-source-state')).toBe('ready');
    });
  });
});

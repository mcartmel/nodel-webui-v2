import { padDirections, type BindingInferenceMetadata } from './registry-base';
import type { ComponentArgumentRule, ComponentDirectionalActions, ComponentPayloadRule } from './types';

// Release/tooling evidence. The browser registry only needs binding syntax.
const ambiguous = (reason: string): ComponentPayloadRule => ({ kind: 'ambiguous', reason });
const passive = ambiguous('passive');
const truthy = ambiguous('truthiness');
const stringScalar: ComponentPayloadRule = { kind: 'scalar', valueType: 'string' };
const numberScalar: ComponentPayloadRule = { kind: 'scalar', valueType: 'number' };
const argument = (attribute = 'arg', defaultValue?: string): ComponentArgumentRule => ({ kind: 'argument', attribute, argTypeAttribute: 'arg-type', ...(defaultValue !== undefined ? { defaultValue } : {}) });
const authoredArgument = argument();
const toggleOn = argument('on-arg', 'true');
const toggleOff = argument('off-arg', 'false');
const toggleArgument: ComponentArgumentRule = { ...toggleOn, alternatives: [{ attribute: 'off-arg', defaultValue: 'false' }] };
const rangeDefaults = { attribute: 'unit', values: { db: { min: -60, max: 10 } }, fallback: { min: 0, max: 100 } };
const meterRange = { kind: 'number', min: 'min', max: 'max', rangeDefaults } as const;
const stepperSignalNumberRule = { kind: 'number', min: 'min', max: 'max', step: 'step' } as const;
const faderSignalNumberRule = { ...stepperSignalNumberRule, rangeDefaults };
const stepperNumberRule: ComponentPayloadRule = { ...stepperSignalNumberRule, argType: 'arg-type', argTypes: ['number', 'string', 'json'] };
const faderNumberRule: ComponentPayloadRule = { ...stepperNumberRule, rangeDefaults };
const childrenChoice = { kind: 'choice', source: 'children', open: false, childTag: 'nodel-button', valueAttribute: 'value', textFallback: 'static-unless-bound', argTypeAttribute: 'arg-type', deselectAttribute: 'allow-deselect' } as const;
const selectChoice: ComponentPayloadRule = { ...childrenChoice, fallbackAttributes: ['arg'], optionsAttribute: 'options-signal', dynamicTarget: 'options' };
const paletteChoice: ComponentPayloadRule = { ...childrenChoice, fallbackAttributes: ['arg', 'color'], formatAttribute: 'format', picker: { attribute: 'picker', value: 'native', excludesAny: ['live'] } };
const toggleSignalDefault: ComponentPayloadRule = { kind: 'default', rule: toggleArgument, unlessPresent: ['on-value', 'off-value', 'partial-on-value', 'partial-off-value'] };
const choiceSignalDefault = (rule: Extract<ComponentPayloadRule, { kind: 'choice' }>): ComponentPayloadRule => ({ kind: 'default', rule });
const dynamicOptionsRule: ComponentPayloadRule = { kind: 'structured', valueType: 'array' };

export const visibilityPayload = ambiguous('visibility-values');

const padDispatch: ComponentDirectionalActions = {
  action: 'action', actions: 'actions', modeAttribute: 'press-mode', modes: { click: ['click'], momentary: ['press', 'release'] }, defaultMode: 'click',
  directions: padDirections.map((direction) => ({
    action: `${direction}-action`, actions: `${direction}-actions`, argument: argument(`${direction}-arg`, direction),
    ...(direction === 'center' ? { availability: { attribute: 'center', excludedValues: ['hide', 'disabled'], includedValues: ['show'], anyAttributes: ['center-action', 'center-actions', 'center-label', 'action', 'actions'] } } : {})
  }))
};

const directionalArguments = Object.fromEntries(padDispatch.directions.flatMap(({ action, actions, argument }) => [[action, argument], [actions, argument]]));
const directionDependent = ambiguous('direction-dependent');
const togglePayloads: Record<string, ComponentPayloadRule> = { toggle: toggleArgument, on: toggleOn, off: toggleOff };
const palettePayloads: Record<string, ComponentPayloadRule> = { select: paletteChoice, live: stringScalar, commit: stringScalar };
const uniformActionPayloads: Record<string, ComponentPayloadRule> = {
  'nodel-page': authoredArgument, 'nodel-button': authoredArgument, 'nodel-shortcut': authoredArgument,
  'nodel-segmented': selectChoice, 'nodel-select': selectChoice, 'nodel-fader': faderNumberRule, 'nodel-stepper': stepperNumberRule
};

function actionPayloads(element: string, attribute: string, phases: string[]): Record<string, ComponentPayloadRule> {
  return Object.fromEntries(phases.map((phase) => {
    const rule = element === 'nodel-toggle' ? togglePayloads[phase]
      : element === 'nodel-palette' ? palettePayloads[phase]
      : element === 'nodel-pad' ? (attribute === 'action' || attribute === 'actions' ? directionDependent : directionalArguments[attribute])
      : uniformActionPayloads[element];
    if (!rule) throw new Error(`Missing action payload classification: ${element}.${attribute}.${phase}`);
    return [phase, rule];
  }));
}

const choiceSignal = ambiguous('selection-feedback');
const selectSignals = { value: choiceSignal, label: passive, disabled: truthy, options: dynamicOptionsRule };
const signalPayloads: Record<string, Record<string, ComponentPayloadRule>> = {
  'nodel-app': { title: passive }, 'nodel-button': { active: ambiguous('truthiness-or-active-matches'), label: passive, disabled: truthy },
  'nodel-toggle': { state: toggleSignalDefault, label: passive, disabled: truthy },
  'nodel-segmented': { ...selectSignals, value: choiceSignalDefault(selectChoice) }, 'nodel-select': { ...selectSignals, value: choiceSignalDefault(selectChoice) },
  'nodel-fader': { value: faderSignalNumberRule, label: passive, disabled: truthy },
  'nodel-stepper': { value: stepperSignalNumberRule, label: passive, disabled: truthy },
  'nodel-pad': { disabled: truthy, label: passive, 'center-disabled': truthy },
  'nodel-readout': {
    value: { kind: 'conditional', when: { attribute: 'type', values: ['number', 'percent', 'db', 'duration'] }, then: numberScalar,
      otherwise: { kind: 'conditional', when: { attribute: 'type', values: ['boolean'] }, then: ambiguous('readout-state-matches'), otherwise: passive } },
    label: passive, variant: stringScalar, suffix: passive, prefix: passive
  },
  'nodel-palette': { value: choiceSignalDefault(paletteChoice), label: passive, disabled: truthy, 'custom-color': stringScalar },
  'nodel-meter': { value: meterRange, peak: meterRange, label: passive },
  'nodel-image': { src: passive, alt: passive, label: passive },
  'nodel-icon': { name: stringScalar, family: stringScalar, style: stringScalar, alt: passive, label: passive, tone: stringScalar },
  'nodel-qrcode': { value: passive, help: passive, label: passive },
  'nodel-status-indicator': { value: ambiguous('indicator-state-aliases'), label: passive },
  'nodel-status': { value: ambiguous('status-scalar-or-structured'), state: ambiguous('status-state-aliases'), level: numberScalar, message: passive, label: passive },
  'nodel-text': { value: passive }, 'nodel-title': { value: passive }, 'nodel-markdown': { value: passive },
  'nodel-clock': { value: ambiguous('date-text-or-epoch') },
  'nodel-host-icon': { host: stringScalar, 'icon-host': stringScalar, href: stringScalar, title: passive, alt: passive }
};

const choiceOwnership = [{ tag: 'nodel-button', phases: ['click'] }];
const palettePicker = { attribute: 'picker', values: ['native'] };
const confirmPresence = ['confirm', 'confirm-title', 'confirm-text', 'confirm-mode', 'confirm-code-signal'];
const dispatchMap: Record<string, NonNullable<ReturnType<BindingInferenceMetadata['dispatch']>>> = {
  'nodel-pad': { directionalActions: padDispatch },
  'nodel-segmented': { ownedChildActions: choiceOwnership },
  'nodel-select': { ownedChildActions: choiceOwnership },
  'nodel-fader': { actionGuards: [{ phases: ['live'], excludesAny: confirmPresence }] },
  'nodel-stepper': { actionGuards: [{ phases: ['live'], excludesAny: confirmPresence, notWhen: { attribute: 'repeat', values: ['off'] } }] },
  'nodel-shortcut': { actionGuards: [{ nonEmpty: ['key'], when: { attribute: 'arg-type', values: ['string', 'number', 'boolean', 'json'] }, strictBindings: true }] },
  'nodel-palette': { ownedChildActions: choiceOwnership, actionContexts: [
    { defaultPhase: 'select', phases: ['select'] },
    { defaultPhase: 'commit', phases: ['live'], when: palettePicker, requiresAny: ['live'], excludesAny: confirmPresence },
    { defaultPhase: 'commit', phases: ['commit'], when: palettePicker, requiresAny: ['live'] },
    { defaultPhase: 'commit', phases: ['commit'], when: palettePicker, alsoWhen: { attribute: 'value-field', values: ['editable'] } }
  ] }
};

export const bindingInference: BindingInferenceMetadata = {
  actionPayloads,
  signalPayload(element, target) {
    const payload = target === 'visibility' ? visibilityPayload : signalPayloads[element]?.[target];
    if (!payload) throw new Error(`Missing signal payload classification: ${element}.${target}`);
    return payload;
  },
  signalReference(attribute) {
    if (attribute === 'visibility') return { kind: 'visibility', payload: visibilityPayload };
    if (attribute === 'confirm-code-signal') return { kind: 'confirmation', defaultAlias: 'ConfirmCode', payload: ambiguous('confirmation-code-scalar') };
    return undefined;
  },
  dispatch: (element) => dispatchMap[element]
};

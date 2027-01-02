import { attributeDefaultMetadata } from './defaults';
import { booleanAttributeNames } from './values';
import { customControlElements } from './custom-controls';
import { customContentElements } from './custom-content';
import { customLayoutElements } from './custom-layout';
import { coreElements } from './core-elements';
import { internalHostElements } from './internal-hosts';
import { BACKGROUND_ATTRIBUTE_NAMES } from '../backgrounds/contract';
import { componentEventMap } from './events';
import type {
  AttributeConsumption,
  ComponentActionBindingContract,
  ComponentAttributeContract,
  ComponentAudience,
  ComponentCompletion,
  ComponentContract,
  ComponentRegistration,
  ComponentSignalBindingContract,
  ComponentPayloadRule,
  ComponentSignalReferenceContract,
  NodelAttributeDefinition,
  NodelElementDefinition,
  NodelNumericConstraint
} from './types';

const coreNames = new Set(['nodel-description', 'nodel-node-list', 'nodel-add-node', 'nodel-node-menu', 'nodel-diagnostics', 'nodel-host-log', 'nodel-diagnostic-charts', 'nodel-toolkit', 'nodel-console', 'nodel-log', 'nodel-actsig', 'nodel-params', 'nodel-bindings', 'nodel-editor', 'nodel-link', 'nodel-topology']);
const internalHosts = new Set(['nodel-toast-host', 'nodel-confirm-host', 'nodel-connectivity-host']);

type ActionBinding = Omit<ComponentActionBindingContract, 'attribute' | 'payloads'>;
const binding = (phases: string[], defaultPhase?: string): ActionBinding => ({ phases, ...(defaultPhase ? { defaultPhase } : {}) });
const explicit = (definition: ActionBinding) => ({ action: definition, actions: definition });
const joined = (definition: ActionBinding, join: ActionBinding) => ({ ...explicit(definition), join });
const selectAction = binding(['select'], 'select');
const padBinding = binding(['click', 'press', 'release']);
export const padDirections = ['up', 'down', 'left', 'right', 'center'] as const;
const actionBindingMap: Record<string, Record<string, ActionBinding>> = {
  'nodel-page': explicit(binding(['activate'], 'activate')),
  'nodel-button': { ...joined(binding(['click', 'press', 'release'], 'click'), binding(['click'], 'click')), 'action-on': binding(['press'], 'press'), 'action-off': binding(['release'], 'release') },
  'nodel-toggle': joined(binding(['toggle', 'on', 'off'], 'toggle'), binding(['toggle'], 'toggle')),
  'nodel-segmented': joined(selectAction, selectAction),
  'nodel-select': joined(selectAction, selectAction),
  'nodel-fader': joined(binding(['live', 'commit'], 'commit'), binding(['commit'], 'commit')),
  'nodel-stepper': joined(binding(['live', 'commit', 'increase', 'decrease'], 'commit'), binding(['commit'], 'commit')),
  'nodel-pad': { ...explicit(padBinding), ...Object.fromEntries(padDirections.flatMap((direction) => [[`${direction}-action`, padBinding], [`${direction}-actions`, padBinding]])) },
  'nodel-palette': joined(binding(['select', 'live', 'commit']), binding(['select', 'commit'])),
  'nodel-shortcut': explicit(binding(['trigger'], 'trigger'))
};

const compositionMap: Record<string, ComponentContract['composition']> = {
  'nodel-control-space': { requiredParent: 'nodel-control-grid' },
  'nodel-template': { advisoryDirectChildren: ['template'] },
  'nodel-segmented': { advisoryDirectChildren: ['nodel-button'] },
  'nodel-select': { advisoryDirectChildren: ['nodel-button'] },
  'nodel-palette': { advisoryDirectChildren: ['nodel-button'] },
  'nodel-shortcut': { requiredParent: 'nodel-app' }
};

const signalTargetMap: Record<string, string[]> = {
  'nodel-app': ['title'], 'nodel-button': ['active', 'label', 'disabled'], 'nodel-toggle': ['state', 'label', 'disabled'], 'nodel-segmented': ['value', 'label', 'disabled', 'options'],
  'nodel-select': ['value', 'label', 'disabled', 'options'], 'nodel-fader': ['value', 'label', 'disabled'], 'nodel-stepper': ['value', 'label', 'disabled'],
  'nodel-pad': ['disabled', 'label', 'center-disabled'], 'nodel-readout': ['value', 'label', 'variant', 'suffix', 'prefix'], 'nodel-palette': ['value', 'label', 'disabled', 'custom-color'],
  'nodel-meter': ['value', 'peak', 'label'], 'nodel-image': ['src', 'alt', 'label'], 'nodel-icon': ['name', 'family', 'style', 'alt', 'label', 'tone'], 'nodel-qrcode': ['value', 'help', 'label'],
  'nodel-status-indicator': ['value', 'label'], 'nodel-status': ['value', 'state', 'level', 'message', 'label'], 'nodel-text': ['value'], 'nodel-title': ['value'],
  'nodel-markdown': ['value'], 'nodel-clock': ['value'], 'nodel-host-icon': ['host', 'icon-host', 'href', 'title', 'alt']
};

export interface BindingInferenceMetadata {
  actionPayloads(element: string, attribute: string, phases: string[]): Record<string, ComponentPayloadRule>;
  signalPayload(element: string, target: string): ComponentPayloadRule;
  signalReference(attribute: string): ComponentSignalReferenceContract | undefined;
  dispatch(element: string): Pick<ComponentContract, 'ownedChildActions' | 'directionalActions' | 'actionContexts' | 'actionGuards'> | undefined;
}

const moduleElements: Array<{ readonly owner: string; readonly elements: readonly NodelElementDefinition[] }> = [
  { owner: 'custom-layout', elements: customLayoutElements },
  { owner: 'custom-controls', elements: customControlElements },
  { owner: 'custom-content', elements: customContentElements },
  { owner: 'core-elements', elements: coreElements },
  { owner: 'internal-hosts', elements: internalHostElements }
];

const moduleOwnership = new Map<string, string[]>();
const elementRegistryMap = new Map<string, NodelElementDefinition>();

for (const { owner, elements } of moduleElements) {
  for (const element of elements) {
    const owners = moduleOwnership.get(element.name) ?? [];
    owners.push(owner);
    moduleOwnership.set(element.name, owners);

    if (!elementRegistryMap.has(element.name)) {
      elementRegistryMap.set(element.name, element);
    }
  }
}

const duplicateOwnership = [...moduleOwnership.entries()]
  .filter(([, owners]) => owners.length > 1)
  .map(([name, owners]) => `${name} (${owners.join(', ')})`);

const historicalContractOrder: string[] = [
  'nodel-app',
  'nodel-toolbar',
  'nodel-page',
  'nodel-row',
  'nodel-column',
  'nodel-footer',
  'nodel-control-grid',
  'nodel-control-space',
  'nodel-group',
  'nodel-template',
  'nodel-button',
  'nodel-toggle',
  'nodel-segmented',
  'nodel-select',
  'nodel-fader',
  'nodel-stepper',
  'nodel-pad',
  'nodel-readout',
  'nodel-palette',
  'nodel-meter',
  'nodel-image',
  'nodel-icon',
  'nodel-link',
  'nodel-qrcode',
  'nodel-status-indicator',
  'nodel-status',
  'nodel-collapse',
  'nodel-description',
  'nodel-text',
  'nodel-title',
  'nodel-markdown',
  'nodel-clock',
  'nodel-theme-toggle',
  'nodel-host-icon',
  'nodel-node-list',
  'nodel-add-node',
  'nodel-node-menu',
  'nodel-diagnostics',
  'nodel-host-log',
  'nodel-diagnostic-charts',
  'nodel-toolkit',
  'nodel-console',
  'nodel-log',
  'nodel-actsig',
  'nodel-params',
  'nodel-bindings',
  'nodel-editor',
  'nodel-toast-host',
  'nodel-confirm-host',
  'nodel-connectivity-host',
  'nodel-shortcut',
  'nodel-topology'
];

const historicalContractNameSet = new Set(historicalContractOrder);
const missingFromModules = historicalContractOrder.filter((name) => !elementRegistryMap.has(name));
const extraFromModules = [...elementRegistryMap.keys()].filter((name) => !historicalContractNameSet.has(name));

if (duplicateOwnership.length > 0) {
  throw new Error(`Duplicate element ownership detected in split modules: ${duplicateOwnership.join('; ')}`);
}

if (missingFromModules.length > 0) {
  throw new Error(`Missing contract definitions for: ${missingFromModules.join(', ')}`);
}

if (extraFromModules.length > 0) {
  throw new Error(`Unexpected split contract definitions not in historical order: ${extraFromModules.join(', ')}`);
}

export const historicalElementOrder = Object.freeze([...historicalContractOrder]);

export const historicalElementIndex = Object.freeze(
  historicalContractOrder.reduce<Record<string, NodelElementDefinition>>((acc, name) => {
    const definition = elementRegistryMap.get(name);
    if (!definition) {
      throw new Error(`Missing contract definition while building map for ${name}`);
    }
    acc[name] = definition;
    return acc;
  }, {})
);

export const rawNodelDocumentElements: NodelElementDefinition[] = historicalContractOrder.map((name) => {
  const definition = historicalElementIndex[name];
  if (!definition) throw new Error(`Missing contract definition while building ordered list for ${name}`);
  return definition;
});

function numericMetadataFor(elementName: string, attribute: NodelAttributeDefinition): NodelNumericConstraint | undefined {
  const name = attribute.name;
  if (elementName === 'nodel-template' && name === 'repeat') return { min: 0, max: 200, clamp: true, normalizesToInteger: true };
  if (elementName === 'nodel-template' && (name === 'start' || name === 'step')) return {};
  if (elementName === 'nodel-control-grid' && name === 'columns') return { min: 1, max: 12, clamp: true, normalizesToInteger: true };
  if (['span', 'sm', 'md', 'lg', 'xl', '2xl'].includes(name) && (elementName === 'nodel-column' || elementName === 'nodel-control-grid')) return { min: 1, max: 12, clamp: true, normalizesToInteger: true };
  if (elementName === 'nodel-column' && ['order', 'sm-order', 'md-order', 'lg-order', 'xl-order', '2xl-order'].includes(name)) return { min: -12, max: 12, clamp: true, normalizesToInteger: true };
  if (['nodel-fader', 'nodel-stepper'].includes(elementName) && ['value', 'min', 'max'].includes(name)) return {};
  if (['nodel-fader', 'nodel-stepper'].includes(elementName) && ['step', 'nudge'].includes(name)) return { min: 0, exclusiveMin: true };
  if (elementName === 'nodel-fader' && name === 'live-interval') return { min: 50, unit: 'ms', clamp: true };
  if (elementName === 'nodel-stepper' && name === 'precision') return { min: 0, max: 10, clamp: true, normalizesToInteger: true };
  if (elementName === 'nodel-stepper' && name === 'repeat-delay') return { min: 0, unit: 'ms', clamp: true };
  if (elementName === 'nodel-stepper' && name === 'repeat-interval') return { min: 50, unit: 'ms', clamp: true };
  if (elementName === 'nodel-readout' && ['min', 'max', 'warn', 'danger'].includes(name)) return {};
  if (elementName === 'nodel-readout' && name === 'precision') return { min: 0, max: 10, clamp: true, normalizesToInteger: true };
  if (elementName === 'nodel-meter' && ['value', 'min', 'max', 'warn', 'danger'].includes(name)) return {};
  if (elementName === 'nodel-node-list' && name === 'poll-interval') return { min: 0, exclusiveMin: true, unit: 'ms' };
  return undefined;
}

function consumptionFor(elementName: string, name: string): { consumption: AttributeConsumption; consumer?: string } {
  if (['visibility', 'visible-value', 'visible-values'].includes(name)) return { consumption: 'observed', consumer: 'signal-visibility-bindings' };
  if (name === 'signals') return { consumption: 'observed' };
  if (elementName === 'nodel-page' && ['title', 'nav-label', 'nav-id', ...BACKGROUND_ATTRIBUTE_NAMES].includes(name)) return { consumption: 'parent', consumer: 'nodel-app' };
  if (elementName === 'nodel-template' && name === 'data-*') return { consumption: 'wildcard' };
  if (elementName === 'nodel-button' && ['value', 'color', 'border'].includes(name)) return { consumption: 'contextual-child', consumer: 'nodel-segmented,nodel-select,nodel-palette' };
  if (['nodel-console', 'nodel-host-log'].includes(elementName) && name === 'collapse-preview') return { consumption: 'contextual-child', consumer: 'nodel-collapse' };
  if (['nodel-group', 'nodel-control-grid'].includes(elementName) && name === 'fill') return { consumption: 'parent', consumer: 'nodel-column,nodel-page' };
  return { consumption: 'observed' };
}
function actionBindingsFor(element: NodelElementDefinition, inference?: BindingInferenceMetadata): ComponentActionBindingContract[] {
  const bindings = actionBindingMap[element.name] ?? {};
  return element.attributes.flatMap((attribute) => {
    const binding = bindings[attribute.name];
    return binding ? [{ attribute: attribute.name, ...binding, ...(inference ? { payloads: inference.actionPayloads(element.name, attribute.name, binding.phases) } : {}) }] : [];
  });
}

function signalBindingsFor(element: NodelElementDefinition, inference?: BindingInferenceMetadata): ComponentSignalBindingContract[] {
  const controllerTargets = signalTargetMap[element.name] ?? [];
  const aggregateTargets = new Set(element.aggregateSignalTargets ?? []);
  return element.attributes.filter((attribute) => attribute.name === 'signal' || attribute.name === 'signals' || attribute.name === 'options-signal' || (attribute.name === 'join' && element.defaultSignalTarget)).map((attribute) => {
    // These inputs share one component controller. Only `signals` includes the
    // common visibility target in autocomplete; visibility has its own scanner.
    const defaultTarget = attribute.name === 'options-signal' ? 'options' : element.defaultSignalTarget;
    const bindingTargets = attribute.name === 'signals' ? [...controllerTargets, 'visibility'] : controllerTargets;
    return {
      attribute: attribute.name,
      ...(defaultTarget ? { defaultTarget } : {}),
      targets: bindingTargets.map((name) => ({ name, aggregations: aggregateTargets.has(name) || name === 'visibility' ? ['any', 'all'] : [], ...(inference ? { payload: inference.signalPayload(element.name, name) } : {}) }))
    };
  });
}

function enrichAttribute(element: NodelElementDefinition, attribute: NodelAttributeDefinition, completion: ComponentCompletion, inference?: BindingInferenceMetadata): ComponentAttributeContract {
  const numeric = attribute.numeric ?? numericMetadataFor(element.name, attribute);
  const binding = attribute.name === 'signal' || attribute.name === 'signals';
  const optionSignal = attribute.name === 'options-signal';
  const confirmationCodeSignal = attribute.name === 'confirm-code-signal';
  const signalReference = inference?.signalReference(attribute.name);
  const actionAlias = attribute.name === 'action-on' || attribute.name === 'action-off';
  const action = !actionAlias && (attribute.name === 'action' || attribute.name === 'actions' || attribute.name.endsWith('-action') || attribute.name.endsWith('-actions'));
  const signalSyntax = binding ? (() => {
    const hasDefault = Boolean(element.defaultSignalTarget);
    const target = hasDefault ? 'SignalName[.path][:target]' : 'SignalName[.path]:target';
    const aggregate = element.aggregateSignalTargets?.map((value) => `${value}(any|all)`).join(', ');
    return `${target}[; or , ${target} ...]${aggregate ? `; aggregate targets: ${aggregate}` : ''}`;
  })() : undefined;
  const consumption = consumptionFor(element.name, attribute.name);
  const lifecycle = (element.name === 'nodel-page' && ['title', 'nav-label', 'nav-id'].includes(attribute.name))
    || (element.name === 'nodel-editor' && attribute.name === 'default-file') ? 'initialization' : 'dynamic';
  const { completable, ...canonicalAttribute } = attribute;
  return {
    ...attributeDefaultMetadata[`${element.name}.${attribute.name}`], ...canonicalAttribute,
    ...(binding ? { valueType: 'binding' as const, syntax: signalSyntax ?? 'SignalName[.path]:target' } : optionSignal ? { valueType: 'binding' as const, syntax: 'SignalName[.path][:target][; or , ...]' } : confirmationCodeSignal ? { valueType: 'string' as const, syntax: 'LocalSignalAlias' } : action ? { valueType: 'string' as const, syntax: 'ActionName[:phase][; or , ActionName[:phase] ...]' } : {}),
    valueType: binding || optionSignal ? 'binding' : confirmationCodeSignal || action ? 'string' : attribute.valueType ?? (attribute.values ? 'enum' : numeric ? (numeric.integer ? 'integer' : 'number') : booleanAttributeNames.has(attribute.name) ? 'boolean' : 'string'),
    ...(numeric ? { numeric } : {}), ...(signalReference ? { signalReference } : {}), completion: completable === false ? 'hidden' : completion, lifecycle, ...consumption
  };
}

function classify(name: string): { audience: ComponentAudience; registration: ComponentRegistration; completion: ComponentCompletion } {
  if (internalHosts.has(name)) return { audience: 'internal', registration: 'auto-host', completion: 'hidden' };
  if (coreNames.has(name)) return { audience: 'core', registration: 'lazy', completion: 'advanced' };
  return { audience: 'custom', registration: 'eager', completion: 'recommended' };
}

export function buildComponentContracts(inference?: BindingInferenceMetadata): ComponentContract[] {
  return rawNodelDocumentElements.map((raw) => {
    const classification = classify(raw.name);
    const canonical = { ...raw };
    delete canonical.defaultSignalTarget;
    delete canonical.aggregateSignalTargets;
    const composition = compositionMap[raw.name];
    return {
      ...canonical,
      ...classification,
      attributes: raw.attributes.map((attribute) => enrichAttribute(raw, attribute, classification.completion, inference)),
      actionBindings: actionBindingsFor(raw, inference),
      signalBindings: signalBindingsFor(raw, inference),
      events: componentEventMap[raw.name] ?? [],
      ...(composition ? { composition } : {}),
      ...inference?.dispatch(raw.name)
    };
  });
}

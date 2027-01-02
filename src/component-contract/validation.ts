import type { ComponentAttributeContract, ComponentContract, ComponentContractDocument, ComponentStyleDefinition } from './types';

const tagName = /^nodel-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const attributeName = /^(?:[a-z0-9][a-z0-9-]*|data-\*)$/;
const eventName = /^[a-z][a-z0-9]+(?:-[a-z0-9]+)+$/;
const packageVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const completions = new Set(['recommended', 'advanced', 'hidden']);
const consumptions = new Set(['observed', 'initialization', 'parent', 'contextual-child', 'wildcard']);
const lifecycles = new Set(['dynamic', 'initialization']);
const audiences = new Set(['custom', 'core', 'internal']);
const registrations = new Set(['eager', 'lazy', 'auto-host']);
const aggregations = new Set(['any', 'all']);
const valueTypes = new Set(['boolean', 'presence-or-text', 'string', 'binding', 'enum', 'enum-or-string', 'number', 'integer', 'template-data']);
const payloadAttributeName = /^[a-z0-9][a-z0-9-]*$/;
const argumentTypes = ['string', 'number', 'boolean', 'json'];
const textAttributes = ['string', 'enum', 'enum-or-string'];
const numericAttributes = ['number', 'integer'];
type Attributes = Map<string, ComponentAttributeContract>;

function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function stringList(value: unknown): value is string[] { return Array.isArray(value) && value.length > 0 && value.every((item: unknown): item is string => typeof item === 'string' && Boolean(item.trim())) && !duplicates(value).length; }
function attributeRef(value: unknown, path: string, errors: string[], attributes?: Attributes, types?: string[]) {
  if (typeof value !== 'string' || !payloadAttributeName.test(value)) errors.push(`${path}: must be an attribute name`);
  else if (attributes && !attributes.has(value)) errors.push(`${path}: references an absent attribute`);
  else if (attributes && types && !types.includes(attributes.get(value)?.valueType ?? '')) errors.push(`${path}: references an attribute of the wrong type`);
}
function attributeMatch(value: unknown, path: string, errors: string[], attributes?: Attributes) {
  if (!record(value)) { errors.push(`${path}: must be an attribute match`); return; }
  validateKeys(value, ['attribute', 'values', 'normalize'], path, errors);
  attributeRef(value.attribute, `${path}.attribute`, errors, attributes, textAttributes);
  if (!stringList(value.values)) errors.push(`${path}.values: must be a unique non-empty string list`);
  if (value.normalize !== undefined && value.normalize !== 'trim-lowercase') errors.push(`${path}.normalize: invalid mode`);
}
function attributeList(value: unknown, path: string, errors: string[], attributes?: Attributes, types?: string[]) {
  if (!stringList(value)) errors.push(`${path}: must be a unique non-empty attribute list`);
  else for (const name of value) attributeRef(name, path, errors, attributes, types);
}

function validatePayloadRule(candidate: unknown, path: string, errors: string[], attributes?: Attributes, allowArgType = true, depth = 0, elements?: Map<string, ComponentContract>) {
  if (!record(candidate) || depth > 12) { errors.push(`${path}: invalid payload rule`); return; }
  if (candidate.kind === 'boolean') {
    validateKeys(candidate, ['kind'], path, errors);
    return;
  }
  if (candidate.kind === 'scalar') {
    validateKeys(candidate, ['kind', 'valueType'], path, errors);
    if (typeof candidate.valueType !== 'string' || !argumentTypes.includes(candidate.valueType)) errors.push(`${path}.valueType: invalid scalar type`);
    return;
  }
  if (candidate.kind === 'structured') {
    validateKeys(candidate, ['kind', 'valueType'], path, errors);
    if (candidate.valueType !== 'object' && candidate.valueType !== 'array') errors.push(`${path}.valueType: invalid structured type`);
    return;
  }
  if (candidate.kind === 'default') {
    validateKeys(candidate, ['kind', 'rule', 'unlessPresent'], path, errors);
    if (allowArgType) errors.push(`${path}.kind: default is only valid for signal payloads`);
    if (!record(candidate.rule) || (candidate.rule.kind !== 'argument' && candidate.rule.kind !== 'choice')) errors.push(`${path}.rule: must be an argument or choice rule`);
    else validatePayloadRule(candidate.rule, `${path}.rule`, errors, attributes, true, depth + 1, elements);
    if (candidate.unlessPresent !== undefined) attributeList(candidate.unlessPresent, `${path}.unlessPresent`, errors, attributes);
    return;
  }
  if (candidate.kind === 'none' || candidate.kind === 'ambiguous') {
    validateKeys(candidate, ['kind', 'reason'], path, errors);
    if (typeof candidate.reason !== 'string' || !candidate.reason.trim()) errors.push(`${path}.reason: required`);
    return;
  }
  if (candidate.kind === 'choice') {
    validateKeys(candidate, ['kind', 'source', 'open', 'childTag', 'valueAttribute', 'fallbackAttributes', 'textFallback', 'argTypeAttribute', 'optionsAttribute', 'dynamicTarget', 'deselectAttribute', 'formatAttribute', 'picker'], path, errors);
    if (candidate.source !== 'options' && candidate.source !== 'children') errors.push(`${path}.source: invalid choice source`);
    if (typeof candidate.open !== 'boolean') errors.push(`${path}.open: must be boolean`);
    if (candidate.childTag !== undefined && (candidate.source !== 'children' || typeof candidate.childTag !== 'string' || !tagName.test(candidate.childTag) || (elements && !elements.has(candidate.childTag)))) errors.push(`${path}.childTag: invalid child reference`);
    const child = typeof candidate.childTag === 'string' ? elements?.get(candidate.childTag) : undefined;
    const childAttributes = child && new Map(child.attributes.map((attribute) => [attribute.name, attribute]));
    if (candidate.valueAttribute !== undefined) attributeRef(candidate.valueAttribute, `${path}.valueAttribute`, errors, childAttributes, textAttributes);
    if (candidate.fallbackAttributes !== undefined) attributeList(candidate.fallbackAttributes, `${path}.fallbackAttributes`, errors, childAttributes, textAttributes);
    if (!candidate.childTag && (candidate.valueAttribute !== undefined || candidate.fallbackAttributes !== undefined)) errors.push(`${path}: child value attributes require childTag`);
    if (candidate.textFallback !== undefined && (candidate.textFallback !== 'static-unless-bound' || candidate.source !== 'children' || !candidate.childTag)) errors.push(`${path}.textFallback: invalid child text fallback`);
    for (const field of ['argTypeAttribute', 'formatAttribute', 'optionsAttribute', 'deselectAttribute']) if (candidate[field] !== undefined) attributeRef(candidate[field], `${path}.${field}`, errors, attributes, field === 'optionsAttribute' ? ['binding'] : field === 'deselectAttribute' ? ['boolean'] : textAttributes);
    if (candidate.dynamicTarget !== undefined && (typeof candidate.dynamicTarget !== 'string' || !payloadAttributeName.test(candidate.dynamicTarget))) errors.push(`${path}.dynamicTarget: invalid target`);
    if (candidate.picker !== undefined) {
      if (!record(candidate.picker)) errors.push(`${path}.picker: invalid picker`);
      else {
        validateKeys(candidate.picker, ['attribute', 'value', 'excludesAny'], `${path}.picker`, errors);
        attributeRef(candidate.picker.attribute, `${path}.picker.attribute`, errors, attributes, textAttributes);
        if (typeof candidate.picker.value !== 'string' || !candidate.picker.value.trim()) errors.push(`${path}.picker.value: required`);
        if (candidate.picker.excludesAny !== undefined) attributeList(candidate.picker.excludesAny, `${path}.picker.excludesAny`, errors, attributes);
      }
    }
    return;
  }
  if (candidate.kind === 'argument') {
    validateKeys(candidate, ['kind', 'attribute', 'argTypeAttribute', 'defaultValue', 'alternatives'], path, errors);
    if (!allowArgType) errors.push(`${path}.kind: argument is only valid for action payloads`);
    attributeRef(candidate.attribute, `${path}.attribute`, errors, attributes, textAttributes);
    if (candidate.argTypeAttribute !== undefined) attributeRef(candidate.argTypeAttribute, `${path}.argTypeAttribute`, errors, attributes, textAttributes);
    if (candidate.defaultValue !== undefined && typeof candidate.defaultValue !== 'string') errors.push(`${path}.defaultValue: must be a string`);
    if (candidate.alternatives !== undefined) {
      if (!Array.isArray(candidate.alternatives) || !candidate.alternatives.length) errors.push(`${path}.alternatives: must be a non-empty list`);
      else {
        const seen = new Set([candidate.attribute]);
        for (const option of candidate.alternatives) {
          if (!record(option)) { errors.push(`${path}.alternatives: invalid argument source`); continue; }
          validateKeys(option, ['attribute', 'defaultValue'], `${path}.alternatives`, errors);
          attributeRef(option.attribute, `${path}.alternatives.attribute`, errors, attributes, textAttributes);
          if (option.defaultValue !== undefined && typeof option.defaultValue !== 'string') errors.push(`${path}.alternatives.defaultValue: must be a string`);
          if (seen.has(option.attribute)) errors.push(`${path}.alternatives.attribute: duplicate argument source`);
          seen.add(option.attribute);
        }
      }
    }
    return;
  }
  if (candidate.kind === 'conditional') {
    validateKeys(candidate, ['kind', 'when', 'then', 'otherwise'], path, errors);
    attributeMatch(candidate.when, `${path}.when`, errors, attributes);
    validatePayloadRule(candidate.then, `${path}.then`, errors, attributes, allowArgType, depth + 1, elements);
    validatePayloadRule(candidate.otherwise, `${path}.otherwise`, errors, attributes, allowArgType, depth + 1, elements);
    return;
  }
  if (candidate.kind !== 'number') { errors.push(`${path}.kind: invalid payload kind`); return; }
  validateKeys(candidate, ['kind', 'min', 'max', 'step', 'rangeDefaults', ...(allowArgType ? ['argType', 'argTypes'] : [])], path, errors);
  if (!allowArgType && candidate.argType !== undefined) errors.push(`${path}.argType: only valid for action payloads`);
  for (const field of ['min', 'max', ...(candidate.step === undefined ? [] : ['step'])]) attributeRef(candidate[field], `${path}.${field}`, errors, attributes, numericAttributes);
  if (candidate.argType !== undefined) attributeRef(candidate.argType, `${path}.argType`, errors, attributes, textAttributes);
  if (candidate.argTypes !== undefined && (!candidate.argType || !stringList(candidate.argTypes) || candidate.argTypes.some((type) => !argumentTypes.includes(type)))) errors.push(`${path}.argTypes: requires argType and supported types`);
  if (candidate.rangeDefaults !== undefined) {
    const defaults = candidate.rangeDefaults;
    const range = (value: unknown, label: string) => {
      if (!record(value) || typeof value.min !== 'number' || typeof value.max !== 'number' || !Number.isFinite(value.min) || !Number.isFinite(value.max) || value.min >= value.max) errors.push(`${label}: invalid finite range`);
      else validateKeys(value, ['min', 'max'], label, errors);
    };
    if (!record(defaults)) errors.push(`${path}.rangeDefaults: invalid defaults`);
    else {
      validateKeys(defaults, ['attribute', 'values', 'fallback'], `${path}.rangeDefaults`, errors);
      attributeRef(defaults.attribute, `${path}.rangeDefaults.attribute`, errors, attributes, textAttributes);
      if (!record(defaults.values) || !Object.keys(defaults.values).length) errors.push(`${path}.rangeDefaults.values: invalid mapping`);
      else for (const [value, limits] of Object.entries(defaults.values)) {
        if (!value.trim()) errors.push(`${path}.rangeDefaults.values: invalid selector`);
        range(limits, `${path}.rangeDefaults.values.${value}`);
      }
      range(defaults.fallback, `${path}.rangeDefaults.fallback`);
    }
  }
}

function isJsonPlain(value: unknown, stack = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || stack.has(value) || Object.getOwnPropertySymbols(value).length) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return false;
  stack.add(value);
  const valid = Object.values(value).every((item) => isJsonPlain(item, stack));
  stack.delete(value);
  return valid;
}

function duplicates(values: string[]): string[] { return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]; }
function validateKeys(value: object, allowed: string[], path: string, errors: string[]) {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) errors.push(`${path}: unexpected keys ${unexpected.sort().join(', ')}`);
}

function validateAttribute(attribute: ComponentAttributeContract, path: string, errors: string[]) {
  validateKeys(attribute, ['name', 'description', 'values', 'valueType', 'syntax', 'numeric', 'defaultValue', 'defaultDescription', 'common', 'legacy', 'completion', 'consumption', 'lifecycle', 'consumer', 'signalReference'], path, errors);
  if (!attributeName.test(attribute.name)) errors.push(`${path}.name: invalid attribute name`);
  if (typeof attribute.description !== 'string' || !attribute.description.trim()) errors.push(`${path}.description: required`);
  if (!valueTypes.has(attribute.valueType ?? '')) errors.push(`${path}.valueType: invalid value type`);
  if (!completions.has(attribute.completion)) errors.push(`${path}.completion: invalid completion`);
  if (!consumptions.has(attribute.consumption)) errors.push(`${path}.consumption: invalid consumption`);
  if (!lifecycles.has(attribute.lifecycle)) errors.push(`${path}.lifecycle: invalid lifecycle`);
  if (attribute.name === 'data-*' && attribute.consumption !== 'wildcard') errors.push(`${path}.consumption: data-* must be wildcard`);
  if (attribute.consumption === 'wildcard' && attribute.name !== 'data-*') errors.push(`${path}.consumption: wildcard is only valid for data-*`);
  if (['parent', 'contextual-child'].includes(attribute.consumption) && !attribute.consumer) errors.push(`${path}.consumer: required for ${attribute.consumption}`);
  if (attribute.consumer !== undefined && !attribute.consumer.trim()) errors.push(`${path}.consumer: must not be empty`);
  if (attribute.signalReference !== undefined) {
    const reference: unknown = attribute.signalReference;
    if (reference === null || typeof reference !== 'object' || Array.isArray(reference)) errors.push(`${path}.signalReference: must be an object`);
    else {
      const record = reference as Record<string, unknown>;
      if (record.kind === 'visibility') {
        validateKeys(record, ['kind', 'payload', 'bindingAttributes'], `${path}.signalReference`, errors);
        if (attribute.name !== 'visibility' || attribute.valueType !== 'binding') errors.push(`${path}.signalReference: visibility references require a binding visibility attribute`);
        if (record.bindingAttributes !== undefined && (!stringList(record.bindingAttributes) || record.bindingAttributes.some((name) => name !== 'signal' && name !== 'signals'))) errors.push(`${path}.signalReference.bindingAttributes: invalid visibility input`);
      } else if (record.kind === 'confirmation') {
        validateKeys(record, ['kind', 'defaultAlias', 'payload'], `${path}.signalReference`, errors);
        if (attribute.name !== 'confirm-code-signal' || attribute.valueType !== 'string') errors.push(`${path}.signalReference: confirmation references require a string confirm-code-signal attribute`);
        if (typeof record.defaultAlias !== 'string' || !record.defaultAlias.trim()) errors.push(`${path}.signalReference.defaultAlias: required`);
      } else errors.push(`${path}.signalReference.kind: invalid reference kind`);
      if (record.payload !== undefined) {
        const payload = record.payload;
        if (!payload || typeof payload !== 'object' || !('kind' in payload) || !['boolean', 'scalar', 'structured', 'none', 'ambiguous'].some((kind) => kind === payload.kind)) errors.push(`${path}.signalReference.payload: requires a context-free rule`);
        else validatePayloadRule(payload, `${path}.signalReference.payload`, errors, undefined, false);
      }
    }
  }
  if (attribute.values !== undefined) {
    if (attribute.values.length === 0) errors.push(`${path}.values: must not be empty`);
    if (!['enum', 'enum-or-string'].includes(attribute.valueType ?? '')) errors.push(`${path}.valueType: values require enum or enum-or-string`);
    if (duplicates(attribute.values).length) errors.push(`${path}.values: duplicate enum value`);
    if (attribute.defaultValue !== undefined && !attribute.values.includes(attribute.defaultValue)) errors.push(`${path}.defaultValue: enum default is not accepted`);
  }
  if (attribute.defaultValue !== undefined && attribute.valueType === 'boolean' && !['true', 'false'].includes(attribute.defaultValue)) errors.push(`${path}.defaultValue: boolean default must be true or false`);
  if (attribute.defaultValue !== undefined && attribute.valueType === 'number' && !Number.isFinite(Number(attribute.defaultValue))) errors.push(`${path}.defaultValue: must be a finite number`);
  if (attribute.defaultValue !== undefined && attribute.valueType === 'integer' && !Number.isInteger(Number(attribute.defaultValue))) errors.push(`${path}.defaultValue: must be an integer`);
  if (attribute.values?.length && attribute.numeric) errors.push(`${path}: enum and numeric constraints are ambiguous`);
  if (attribute.numeric) {
    if (!['number', 'integer'].includes(attribute.valueType ?? '')) errors.push(`${path}.valueType: numeric constraints require a numeric type`);
    validateKeys(attribute.numeric, ['integer', 'normalizesToInteger', 'min', 'exclusiveMin', 'max', 'unit', 'clamp'], `${path}.numeric`, errors);
    const { min, max, exclusiveMin } = attribute.numeric;
    if (min !== undefined && !Number.isFinite(min)) errors.push(`${path}.numeric.min: must be finite`);
    if (max !== undefined && !Number.isFinite(max)) errors.push(`${path}.numeric.max: must be finite`);
    if (min !== undefined && max !== undefined && (min > max || (min === max && exclusiveMin))) errors.push(`${path}.numeric: invalid range`);
    if (attribute.defaultValue !== undefined && (attribute.valueType === 'number' || attribute.valueType === 'integer')) {
      const value = Number(attribute.defaultValue);
      if (!Number.isFinite(value) || (min !== undefined && (exclusiveMin ? value <= min : value < min)) || (max !== undefined && value > max)) errors.push(`${path}.defaultValue: outside numeric range`);
    }
  }
  if (!isJsonPlain(attribute)) errors.push(`${path}: contains non-JSON plain data`);
}

function validateStructuredElement(element: ComponentContract, path: string, names: Map<string, ComponentContract>, errors: string[]) {
  validateKeys(element, ['name', 'description', 'snippet', 'catalogue', 'audience', 'registration', 'completion', 'attributes', 'actionBindings', 'signalBindings', 'events', 'composition', 'ownedChildActions', 'directionalActions', 'actionContexts', 'actionGuards'], path, errors);
  if (!audiences.has(element.audience)) errors.push(`${path}.audience: invalid audience`);
  if (!registrations.has(element.registration)) errors.push(`${path}.registration: invalid registration`);
  if (!completions.has(element.completion)) errors.push(`${path}.completion: invalid completion`);
  if (element.registration === 'auto-host' && (element.audience !== 'internal' || element.completion !== 'hidden' || element.catalogue)) errors.push(`${path}: auto-host elements must be internal, hidden, and not catalogue-visible`);
  const attributes = new Map(element.attributes.map((attribute) => [attribute.name, attribute]));
  const actionAttributes = element.actionBindings.map((binding) => binding.attribute);
  if (duplicates(actionAttributes).length) errors.push(`${path}.actionBindings: duplicate action attribute`);
  for (const binding of element.actionBindings) {
    const bindingPath = `${path}.actionBindings.${binding.attribute}`;
    validateKeys(binding, ['attribute', 'phases', 'defaultPhase', 'payloads'], bindingPath, errors);
    attributeRef(binding.attribute, bindingPath, errors, attributes, ['string']);
    if (binding.phases.length === 0) errors.push(`${bindingPath}.phases: must not be empty`);
    if (duplicates(binding.phases).length) errors.push(`${bindingPath}.phases: duplicate phase`);
    if (binding.phases.some((phase) => typeof phase !== 'string' || !phase.trim())) errors.push(`${bindingPath}.phases: invalid phase`);
    if (binding.defaultPhase !== undefined && !binding.phases.includes(binding.defaultPhase)) errors.push(`${bindingPath}.defaultPhase: absent phase`);
    if (binding.payloads !== undefined) {
      if (!binding.payloads || typeof binding.payloads !== 'object' || Array.isArray(binding.payloads)) errors.push(`${bindingPath}.payloads: must be an object`);
      else for (const [phase, rule] of Object.entries(binding.payloads)) {
        if (!binding.phases.includes(phase)) errors.push(`${bindingPath}.payloads.${phase}: absent phase`);
        validatePayloadRule(rule, `${bindingPath}.payloads.${phase}`, errors, attributes, true, 0, names);
        validateDynamicTarget(rule, element, `${bindingPath}.payloads.${phase}`, errors);
      }
    }
  }
  const signalAttributes = element.signalBindings.map((binding) => binding.attribute);
  if (duplicates(signalAttributes).length) errors.push(`${path}.signalBindings: duplicate signal attribute`);
  for (const binding of element.signalBindings) {
    const bindingPath = `${path}.signalBindings.${binding.attribute}`;
    validateKeys(binding, ['attribute', 'defaultTarget', 'targets'], bindingPath, errors);
    attributeRef(binding.attribute, bindingPath, errors, attributes, ['binding', 'string']);
    const targets = binding.targets.map((target) => target.name);
    if (targets.length === 0) errors.push(`${bindingPath}.targets: must not be empty`);
    if (duplicates(targets).length) errors.push(`${bindingPath}.targets: duplicate target`);
    if (binding.defaultTarget !== undefined && (typeof binding.defaultTarget !== 'string' || !binding.defaultTarget.trim() || !targets.includes(binding.defaultTarget))) errors.push(`${bindingPath}.defaultTarget: absent target`);
    for (const target of binding.targets) {
      validateKeys(target, ['name', 'aggregations', 'payload'], `${bindingPath}.targets.${target.name}`, errors);
      if (target.payload !== undefined) {
        validatePayloadRule(target.payload, `${bindingPath}.targets.${target.name}.payload`, errors, attributes, false, 0, names);
        validateDynamicTarget(target.payload, element, `${bindingPath}.targets.${target.name}.payload`, errors);
      }
      if (typeof target.name !== 'string' || !target.name.trim()) errors.push(`${bindingPath}.targets: invalid target`);
      if (duplicates(target.aggregations).length) errors.push(`${bindingPath}.targets.${target.name}.aggregations: duplicate aggregation`);
      if (target.aggregations.some((aggregation) => !aggregations.has(aggregation))) errors.push(`${bindingPath}.targets.${target.name}.aggregations: invalid aggregation`);
    }
  }
  const eventNames = element.events.map((event) => event.name);
  if (duplicates(eventNames).length) errors.push(`${path}.events: duplicate event`);
  for (const event of element.events) {
    validateKeys(event, ['name', 'description', 'bubbles', 'composed', 'detailFields'], `${path}.events.${event.name}`, errors);
    if (!eventName.test(event.name)) errors.push(`${path}.events.${event.name}.name: invalid event name`);
    if (typeof event.bubbles !== 'boolean' || typeof event.composed !== 'boolean') errors.push(`${path}.events.${event.name}: propagation flags are required`);
    if (duplicates(event.detailFields).length) errors.push(`${path}.events.${event.name}.detailFields: duplicate detail field`);
  }
  for (const reference of [element.composition?.requiredParent, ...(element.composition?.requiredDirectChildren ?? []), ...(element.composition?.advisoryDirectChildren ?? [])]) {
    if (reference && reference !== 'template' && !names.has(reference)) errors.push(`${path}.composition: invalid reference ${reference}`);
  }
  if (element.composition) validateKeys(element.composition, ['requiredParent', 'requiredDirectChildren', 'advisoryDirectChildren'], `${path}.composition`, errors);
  validateDispatch(element, path, errors, names, attributes);
  for (const attribute of element.attributes) for (const reference of attribute.consumer?.split(',') ?? []) if (reference.startsWith('nodel-') && !names.has(reference)) errors.push(`${path}.attributes.${attribute.name}.consumer: invalid reference ${reference}`);
  if (!isJsonPlain(element)) errors.push(`${path}: contains non-JSON plain data`);
}

function validateDynamicTarget(rule: unknown, element: ComponentContract, path: string, errors: string[], depth = 0) {
  if (!record(rule) || depth > 12) return;
  if (rule.kind === 'default') validateDynamicTarget(rule.rule, element, `${path}.rule`, errors, depth + 1);
  if (rule.kind === 'conditional') {
    validateDynamicTarget(rule.then, element, `${path}.then`, errors, depth + 1);
    validateDynamicTarget(rule.otherwise, element, `${path}.otherwise`, errors, depth + 1);
  }
  if (rule.kind === 'choice' && rule.dynamicTarget !== undefined) {
    const matches = (binding: ComponentContract['signalBindings'][number]) => binding.targets.some(({ name, aggregations, payload }) => name === rule.dynamicTarget && !aggregations.length && payload?.kind === 'structured' && payload.valueType === 'array');
    if (!element.signalBindings.some(matches)) errors.push(`${path}.dynamicTarget: must reference an unaggregated array target`);
    if (rule.optionsAttribute !== undefined && !element.signalBindings.some((binding) => binding.attribute === rule.optionsAttribute && (binding.defaultTarget === undefined || binding.defaultTarget === rule.dynamicTarget) && matches(binding))) errors.push(`${path}.optionsAttribute: must default to the dynamic target`);
  }
}

function validateDispatch(element: ComponentContract, path: string, errors: string[], elements: Map<string, ComponentContract>, attributes: Attributes) {
  const actions = new Map(element.actionBindings.map((binding) => [binding.attribute, binding]));
  const supported = new Set(element.actionBindings.flatMap((binding) => binding.phases));
  const phases = (value: unknown, allowed: Set<string>, at: string) => {
    if (!stringList(value) || value.some((phase) => !allowed.has(phase))) errors.push(`${at}: invalid or unsupported phases`);
  };
  if (element.actionGuards !== undefined) {
    const at = `${path}.actionGuards`;
    if (!Array.isArray(element.actionGuards) || !element.actionGuards.length || !supported.size) errors.push(`${at}: must be a non-empty list on an action-bearing element`);
    else for (const guard of element.actionGuards as unknown[]) {
      if (!record(guard)) { errors.push(`${at}: invalid guard`); continue; }
      validateKeys(guard, ['phases', 'when', 'notWhen', 'requiresAll', 'excludesAny', 'nonEmpty', 'strictBindings'], at, errors);
      if (guard.phases !== undefined) phases(guard.phases, supported, `${at}.phases`);
      for (const name of ['when', 'notWhen']) if (guard[name] !== undefined) attributeMatch(guard[name], `${at}.${name}`, errors, attributes);
      for (const name of ['requiresAll', 'excludesAny', 'nonEmpty']) if (guard[name] !== undefined) attributeList(guard[name], `${at}.${name}`, errors, attributes, name === 'nonEmpty' ? textAttributes : undefined);
      if (guard.strictBindings !== undefined && typeof guard.strictBindings !== 'boolean') errors.push(`${at}.strictBindings: must be boolean`);
      if (!['when', 'notWhen', 'requiresAll', 'excludesAny', 'nonEmpty'].some((name) => guard[name] !== undefined) && guard.strictBindings !== true) errors.push(`${at}: requires at least one constraint`);
    }
  }
  if (element.ownedChildActions !== undefined) {
    const at = `${path}.ownedChildActions`;
    if (!Array.isArray(element.ownedChildActions) || !element.ownedChildActions.length) errors.push(`${at}: must be a non-empty list`);
    else {
      const seen = new Set<unknown>();
      for (const owner of element.ownedChildActions as unknown[]) {
        if (!record(owner)) { errors.push(`${at}: invalid ownership`); continue; }
        validateKeys(owner, ['tag', 'phases', 'mode'], at, errors);
        const child = typeof owner.tag === 'string' ? elements.get(owner.tag) : undefined;
        if (!child || seen.has(owner.tag)) errors.push(`${at}.tag: unknown or duplicate child`);
        seen.add(owner.tag);
        phases(owner.phases, new Set(child?.actionBindings.flatMap((binding) => binding.phases)), `${at}.phases`);
        if (owner.mode !== undefined) attributeMatch(owner.mode, `${at}.mode`, errors, attributes);
      }
    }
  }
  if (element.actionContexts !== undefined) {
    const at = `${path}.actionContexts`;
    if (!Array.isArray(element.actionContexts) || !element.actionContexts.length) errors.push(`${at}: must be a non-empty list`);
    else for (const context of element.actionContexts as unknown[]) {
      if (!record(context)) { errors.push(`${at}: invalid context`); continue; }
      validateKeys(context, ['defaultPhase', 'phases', 'when', 'alsoWhen', 'requiresAny', 'excludesAny'], at, errors);
      if (typeof context.defaultPhase !== 'string' || !supported.has(context.defaultPhase)) errors.push(`${at}.defaultPhase: unsupported phase`);
      phases(context.phases, supported, `${at}.phases`);
      for (const key of ['when', 'alsoWhen']) if (context[key] !== undefined) attributeMatch(context[key], `${at}.${key}`, errors, attributes);
      for (const key of ['requiresAny', 'excludesAny']) if (context[key] !== undefined) attributeList(context[key], `${at}.${key}`, errors, attributes);
    }
  }
  if (element.directionalActions !== undefined) {
    const at = `${path}.directionalActions`;
    const dispatch: unknown = element.directionalActions;
    if (!record(dispatch)) { errors.push(`${at}: invalid dispatch`); return; }
    validateKeys(dispatch, ['action', 'actions', 'modeAttribute', 'modes', 'defaultMode', 'directions'], at, errors);
    const used = new Set<unknown>();
    const pair = (entry: Record<string, unknown>, label: string) => {
      for (const key of ['action', 'actions']) {
        const name = entry[key];
        if (typeof name !== 'string' || !actions.has(name) || used.has(name)) errors.push(`${label}.${key}: absent or duplicate binding`);
        used.add(name);
      }
    };
    pair(dispatch, at);
    attributeRef(dispatch.modeAttribute, `${at}.modeAttribute`, errors, attributes, textAttributes);
    if (!record(dispatch.modes) || typeof dispatch.defaultMode !== 'string' || !Object.hasOwn(dispatch.modes, dispatch.defaultMode)) errors.push(`${at}.modes: invalid mode or default`);
    else for (const [key, activePhases] of Object.entries(dispatch.modes)) phases(activePhases, supported, `${at}.modes.${key}`);
    if (!Array.isArray(dispatch.directions) || !dispatch.directions.length) { errors.push(`${at}.directions: must be a non-empty list`); return; }
    for (const direction of dispatch.directions as unknown[]) {
      const label = `${at}.directions`;
      if (!record(direction)) { errors.push(`${label}: invalid direction`); continue; }
      validateKeys(direction, ['action', 'actions', 'argument', 'availability'], label, errors);
      pair(direction, label);
      if (!record(direction.argument) || direction.argument.kind !== 'argument') errors.push(`${label}.argument: invalid directional argument`);
      else validatePayloadRule(direction.argument, `${label}.argument`, errors, attributes);
      if (direction.availability !== undefined) {
        const flags = direction.availability;
        if (!record(flags)) { errors.push(`${label}.availability: invalid availability`); continue; }
        validateKeys(flags, ['attribute', 'excludedValues', 'includedValues', 'anyAttributes'], `${label}.availability`, errors);
        attributeRef(flags.attribute, `${label}.availability.attribute`, errors, attributes, textAttributes);
        if (!stringList(flags.excludedValues) || !stringList(flags.includedValues) || flags.includedValues.some((value) => (flags.excludedValues as string[]).includes(value))) errors.push(`${label}.availability: invalid included/excluded values`);
        attributeList(flags.anyAttributes, `${label}.availability.anyAttributes`, errors, attributes);
      }
    }
  }
}

export function validateComponentContract(document: ComponentContractDocument): string[] {
  const errors: string[] = [];
  validateKeys(document, ['schemaVersion', 'packageVersion', 'commonAttributes', 'elements', 'styles'], 'document', errors);
  if (document.schemaVersion !== 1) errors.push('schemaVersion: must be 1');
  if (typeof document.packageVersion !== 'string' || !packageVersion.test(document.packageVersion)) errors.push('packageVersion: must be a semantic version');
  if (document.elements.length === 0) errors.push('elements: must not be empty');
  if (document.commonAttributes.length === 0) errors.push('commonAttributes: must not be empty');
  const names = new Map<string, ComponentContract>();
  document.elements.forEach((element, index) => { const path = `elements[${index}]`; if (!tagName.test(element.name)) errors.push(`${path}.name: invalid element name`); if (names.has(element.name)) errors.push(`${path}.name: duplicate element ${element.name}`); names.set(element.name, element); });
  document.elements.forEach((element, index) => {
    const path = `elements[${index}]`; const attributes = element.attributes.map((attribute) => attribute.name);
    for (const name of duplicates(attributes)) errors.push(`${path}.attributes: duplicate attribute ${name}`);
    element.attributes.forEach((attribute, attributeIndex) => validateAttribute(attribute, `${path}.attributes[${attributeIndex}]`, errors));
    validateStructuredElement(element, path, names, errors);
  });
  for (const name of duplicates(document.commonAttributes.map((attribute) => attribute.name))) errors.push(`commonAttributes: duplicate attribute ${name}`);
  document.commonAttributes.forEach((attribute, index) => validateAttribute(attribute, `commonAttributes[${index}]`, errors));
  validateKeys(document.styles, ['semanticClasses', 'stateClasses', 'tailwindUtilities'], 'styles', errors);
  const styleGroups: ComponentStyleDefinition[][] = [document.styles.semanticClasses, document.styles.stateClasses, document.styles.tailwindUtilities];
  const styleNames = styleGroups.flat().map((style) => style.name);
  for (const name of duplicates(styleNames)) errors.push(`styles: duplicate style name ${name}`);
  for (const [category, styles] of Object.entries(document.styles) as [string, ComponentStyleDefinition[]][] ) {
    if (!Array.isArray(styles) || styles.length === 0) errors.push(`styles.${category}: must not be empty`);
    else styles.forEach((style, index) => {
      validateKeys(style, ['name', 'description'], `styles.${category}[${index}]`, errors);
      if (typeof style.name !== 'string' || !style.name || typeof style.description !== 'string' || !style.description) errors.push(`styles.${category}[${index}]: invalid style`);
    });
  }
  if (!isJsonPlain(document)) errors.push('document: contains non-JSON plain data');
  return errors.sort((a, b) => a.localeCompare(b));
}

export function assertValidComponentContract(document: ComponentContractDocument): void { const errors = validateComponentContract(document); if (errors.length) throw new Error(errors.join('\n')); }
